import type { DateContext } from "@k2b/stdlib";
import type { JSX } from "solid-js";
import type { CalendarItem, SpaceColumn, SpaceItemTemplate, SpaceTag } from "@/contracts";
import type { CreateMenuChoice } from "../shared/create-menu";
import type { CalendarTray } from "../workspace/workspace-types";
import type { CalendarColorBy, CalendarFilter } from "./filter";
import type { CalendarRange } from "./range";

export type CalendarView = "day" | "week" | "month" | "year";

/** Weather data for a specific date */
export type DayWeather = {
  tempMin: number;
  tempMax: number;
  icon: string; // Tabler icon name
};

export type CalendarProps = {
  spaceId: string;
  /** The page's controls in the calendar's own header row, right after the period title: its filters and count. */
  toolbarContent?: JSX.Element;
  items: CalendarItem[];
  columns: SpaceColumn[];
  tags: SpaceTag[];
  /** Event templates offered when a slot creates an event. */
  templates?: SpaceItemTemplate[];
  filter: CalendarFilter;
  selectedItemId?: string;
  view: CalendarView;
  date: Date;
  baseUrl: string;
  dateConfig?: DateContext;
  canWrite: boolean;
  /** The reader, whose own claim on a task goes with checking it off in the tray below the day view. */
  currentUserId?: string;
  onNavigateHref?: (href: string) => void;
  onRouteChange?: (href: string, options?: { replace?: boolean }) => void | Promise<void>;
  onPrefetch?: (href: string) => void;
  navigationPending?: boolean;
  /** Weather forecasts indexed by date string (YYYY-MM-DD) */
  weather?: Record<string, DayWeather>;
  /** Overdue and undated tasks below the day view; null while the calendar shows only events or the day loads. */
  tray?: CalendarTray | null;
  /** The days `items` cover; the day and week views scroll through them. */
  range?: CalendarRange;
  /** Day and week views: load the week before or after the loaded days. */
  onLoadEarlier?: () => unknown;
  onLoadLater?: () => unknown;
  /**
   * Day and week views: names the day the reader scrolled to in the URL, as `href`. Without it the calendar replaces
   * the URL itself.
   */
  onFollowHref?: (href: string) => void;
  /** Hands the page the calendar's filter and colour changes, which keep the day the reader scrolled to. */
  /** The page drives the calendar: its filter bar, its colour choice, and the head's create menu (on the selected days). */
  onControls?: (controls: {
    setFilter: (patch: Partial<CalendarFilter>) => void;
    setColorBy: (colorBy: CalendarColorBy) => void;
    /** Another view on the day the reader scrolled to, as the calendar's own view links did. */
    setView: (view: CalendarView) => void;
    choose: (choice: CreateMenuChoice) => void;
    /**
     * Completes or reopens a task as the grid's box does: the reader's claim goes with it, someone else's only after a
     * confirmation, and a toast offers Undo. Rejects when refused or declined.
     */
    complete: (itemId: string, completed: boolean) => Promise<void>;
  }) => void;
  /** The number of entries in view, for the page's status row. */
  onShownCount?: (count: number) => void;
};
