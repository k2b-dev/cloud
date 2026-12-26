import { cloudAvatarSource } from "@k2b/cloud/account/ui";
import { cloudIdMessages, useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { listenPopState } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import {
  type Action,
  Avatar,
  Bar,
  Canvas,
  Menu,
  type MenuEntry,
  menuKeys,
  Pane,
  Tabs,
  type TimeCalendarController,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import type { SpaceAssignableUser } from "@/contracts";
import { spaceCommandMessages } from "../../../../commands";
import SpacesNav, { useSpacesNav } from "../../../_components/spaces-nav";
import { createSpaceCommands } from "../../../space-commands";
import { useSpaceMessages } from "../../messages";
import { readCalendarPlace } from "../calendar/place";
import ItemDetailPane from "../detail/ItemDetailPane";
import { useItemDetailRoute } from "../detail/item-detail-route";
import { boardFilter, defaultFilter, parseFilterFromUrl } from "../filter/types";
import { createSpaceSearch } from "../search/SearchButton";
import { type CreateMenuChoice, createMenuEntries } from "../shared/create-menu";
import { createIcalCopy } from "../sidebar/CopyICalButton";
import { createItemController } from "../sidebar/create-item";
import { spacePrimaryHref } from "../sidebar/space-primary";
import type { SpacesSidebarData } from "../sidebar/spaces-navigation";
import BoardPane from "./BoardPane";
import ItemsPane from "./ItemsPane";
import { createKanbanShortcuts } from "./kanban-shortcuts";
import RememberSpace from "./RememberSpace";
import SpaceLiveEvents from "./SpaceLiveEvents";
import SpacesCalendarRoute from "./SpacesCalendarRoute";
import { ActiveView, useViewNavigation } from "./view-navigation";
import { SPACES_DETAIL_NAVIGATION_EVENT } from "./workspace-events";
import { buildSpacesItemLinkBaseUrl, buildSpacesPaginationBaseUrl, type SpacesWorkspaceState } from "./workspace-types";

type OkWorkspaceState = Extract<SpacesWorkspaceState, { kind: "ok" }>;
type View = OkWorkspaceState["currentView"];

export type SpaceScreenProps = {
  sidebar: SpacesSidebarData;
  people: SpaceAssignableUser[];
  state: OkWorkspaceState;
  dateConfig?: DateContext;
  mailIntegrationAvailable: boolean;
};

const VIEWS = [
  { id: "list", icon: "layout-list" },
  { id: "table", icon: "table" },
  { id: "kanban", icon: "layout-kanban" },
  { id: "calendar", icon: "calendar" },
] as const;

/** Where a view's links start: the Space with the view's own filters, without the open item. */
const routeOf = (state: OkWorkspaceState, dateConfig?: DateContext) => {
  const baseSpaceUrl = `/app/spaces/${state.space.id}`;
  const url = new URL(`${baseSpaceUrl}${state.query ? `?${state.query}` : ""}`, "http://spaces.local");
  const view = state.currentView;
  const filter =
    view === "list" || view === "table"
      ? parseFilterFromUrl(url)
      : view === "kanban"
        ? boardFilter(parseFilterFromUrl(url))
        : defaultFilter;
  const hasViewOverride = state.hasOverride && url.searchParams.has("view");
  return {
    initialHref: `${url.pathname}${url.search}`,
    filter,
    itemLinkBaseUrl: buildSpacesItemLinkBaseUrl({
      baseSpaceUrl,
      currentView: view,
      filter,
      hasViewOverride,
      calendarView: state.calendarView,
      calendarDate: state.calendarDate,
      calendarFilter: state.calendarFilter,
      dateConfig,
    }),
    paginationBaseUrl: buildSpacesPaginationBaseUrl({ baseSpaceUrl, filter, hasViewOverride, currentView: view }),
  };
};

/**
 * A Space on v2: the Spaces sidebar, the views as tabs with the search, the Space's menu and "New task" in the head,
 * the view below, and the open item beside it. The address holds the view, its filters and the open item.
 */
export default function SpaceScreen(props: SpaceScreenProps) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const toast = useToast();
  const state = props.state;
  const { shown, view, open, active, registerRows } = useViewNavigation(state);
  const route = createMemo(() => routeOf(shown(), props.dateConfig));
  const spaceHref = `/app/spaces/${state.space.id}`;
  const nav = useSpacesNav({
    ...props.sidebar,
    current: { kind: "space", id: state.space.id },
    canCreate: true,
    get view() {
      return view();
    },
  });
  const detail = useItemDetailRoute(
    {
      spaceId: state.space.id,
      initialSource: route().initialHref,
      owns: active.owns,
      onSelect: active.cancel,
      wormholes: state.wormholes,
      initialDetail: state.selectedItemDetail,
      canWrite: state.canWrite,
    },
    (message) => toast(message, { status: "bad" }),
  );

  createSpaceCommands({ current: () => (state.canWrite ? state.space : undefined), dateConfig: props.dateConfig });
  const create = createItemController({
    space: state.space,
    columns: state.space.columns,
    tags: state.space.tags,
    templates: state.space.templates,
    dateConfig: props.dateConfig,
    get defaultType() {
      return view() === "calendar" ? "event" : "task";
    },
  });
  // On the calendar the head creates through the calendar, which knows the selected days and the day it shows.
  const [calendarChoose, setCalendarChoose] = createSignal<(choice: CreateMenuChoice) => void>();
  const createEntries = createMemo(() =>
    createMenuEntries({
      kind: view() === "calendar" ? "calendar" : "task",
      templates: state.space.templates,
      shortcuts: true,
      t,
      locale: locale(),
      choose: (choice) => (calendarChoose() ?? create.choose)(choice),
    }),
  );
  const primaryLabel = () => (view() === "calendar" ? t.newEvent : t.newTask);
  createEffect(() => {
    if (!state.canWrite) return;
    const commands = spaceCommandMessages.resolve([locale()]).t;
    // n makes a blank task where the view shows tasks; the calendar registers its own n and Shift+N.
    if (view() !== "calendar")
      onCleanup(
        registerContextAwareCommand({
          id: "spaces.task.blank",
          title: t.createMenuBlankTask,
          description: commands.createDescription({ name: state.space.name }),
          icon: "ti ti-plus",
          shortcut: "n",
          action: () => create.createItem({ type: "task" }),
        }),
      );
    // The compose commands open the same form as the head, also from the command palette and `?command=` links.
    for (const type of ["task", "event"] as const)
      onCleanup(
        registerContextAwareCommand({
          id: `spaces.${type}.compose`,
          title: type === "task" ? t.newTask : t.newEvent,
          description: commands.createDescription({ name: state.space.name }),
          icon: type === "task" ? "ti ti-checkbox" : "ti ti-calendar-event",
          ...(type === (view() === "calendar" ? "event" : "task") ? { shortcut: "mod+alt+n" } : {}),
          action: { command: `spaces.${type}.compose`, input: { spaceId: state.space.id } },
        }),
      );
  });

  const searchSpace = createSpaceSearch({ spaceId: state.space.id, spaceName: state.space.name });
  createEffect(() =>
    onCleanup(
      registerContextAwareCommand({
        id: "spaces.search",
        title: t.searchItemsCommand,
        description: spaceCommandMessages.resolve([locale()]).t.searchDescription({ name: state.space.name }),
        icon: "ti ti-search",
        shortcut: "mod+shift+k",
        action: () => void searchSpace(),
      }),
    ),
  );

  const ical = createIcalCopy({ icalToken: state.space.icalToken });
  const shortcuts = createKanbanShortcuts({ canWrite: state.canWrite });
  const [calendarController, setCalendarController] = createSignal<TimeCalendarController>();
  createEffect(() => {
    if (view() !== "calendar") {
      setCalendarChoose(undefined);
      setCalendarController(undefined);
    }
  });
  // Menu selection closes first. Focus the visible page-menu trigger before the dialog captures its opener,
  // also when the same command starts with ? rather than a menu item.
  const openCalendarShortcuts = () =>
    queueMicrotask(() => {
      const trigger = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => button.getAttribute("aria-label") === t.headSpaceMenu && button.getClientRects().length > 0,
      );
      trigger?.focus({ preventScroll: true });
      void calendarController()
        ?.openShortcuts()
        .then(() => trigger?.focus({ preventScroll: true }));
    });
  createEffect(() => {
    if (view() !== "calendar") return;
    onCleanup(
      registerContextAwareCommand({
        id: "spaces.calendar.shortcuts",
        title: t.keyboardShortcuts,
        description: t.keyboardShortcuts,
        icon: "ti ti-keyboard",
        shortcut: "shift+/",
        action: openCalendarShortcuts,
      }),
    );
  });
  const cloudId = useCloudIdCopy();
  /**
   * The Space's main action, at the top of the sidebar and floating on the phone: a command link (the view's address with
   * `?command=`), so it also works before the page is live and opens in a new tab; a plain click opens the form in place.
   */
  const createAction = (): Action => ({
    label: primaryLabel(),
    icon: "plus",
    href: spacePrimaryHref({ space: state.space, query: committedQuery(), currentView: view() }),
    onNavigate: () => {
      const viaCalendar = calendarChoose();
      if (viaCalendar) viaCalendar({ type: "blank", kind: "event" });
      else void create.createItem({ type: view() === "calendar" ? "event" : "task" });
    },
  });
  const spaceMenu = (): MenuEntry[] => {
    const main = [
      { label: t.spaceSettings, icon: "settings", href: `${spaceHref}/settings` },
      // Head rule (29.11.): no search field in a head; the Space's search is the Cloud search scoped to it, here and with
      // mod+shift+k, whose keycaps follow the keyboard (⌘ ⇧ K on a Mac).
      {
        label: t.searchInSpace({ space: state.space.name }),
        icon: "search",
        keys: menuKeys("mod+shift+k"),
        onClick: () => void searchSpace(),
      },
      ...(view() === "calendar" || view() === "kanban"
        ? [
            {
              label: t.keyboardShortcuts,
              icon: "keyboard",
              onClick: view() === "calendar" ? openCalendarShortcuts : () => void shortcuts(),
            },
          ]
        : []),
    ];
    const links = [
      ...(state.space.icalToken
        ? [
            {
              label: ical.copied() ? t.copiedIcalUrl : t.copyIcalUrl,
              icon: ical.copied() ? "check" : "calendar-share",
              onClick: async () => {
                try {
                  await ical.handleCopy();
                  if (ical.copied()) toast(t.copiedIcalUrl, { status: "ok" });
                } catch {
                  toast(t.headCopyFailed, { status: "bad" });
                }
              },
            },
          ]
        : []),
      ...(cloudId.available()
        ? [
            {
              label: cloudIdMessages.resolve([locale()]).t.copy,
              icon: "id",
              onClick: () => cloudId.copy({ type: "spaces.space", id: state.space.id }),
            },
          ]
        : []),
    ];
    const create = state.canWrite ? createEntries() : [];
    const commands = create.filter((entry) => entry !== "separator" && "label" in entry);
    const templates = create.filter((entry) => entry !== "separator" && "title" in entry);
    const long = main.length + links.length + commands.length > 7;
    return [
      ...main,
      ...(long ? [{ title: t.createMenuNew, items: commands }] : commands),
      ...(long ? [{ title: t.links, items: links }] : links),
      ...templates,
      ...(props.people.length
        ? [
            {
              title: t.headPeople,
              // The people are named, not chosen: no entry has a deed, so each one is `disabled` and reads dimmed.
              // k2b-ui gap: Menu has no read-only entry (full-strength words that focus passes over) for a list it
              // only names; Spaces has no per-person filter that could give the entries a deed.
              items: props.people.map((person) => ({
                label: person.displayName,
                icon: person.kind === "service_account" ? "robot" : "user",
                disabled: true,
              })),
            },
          ]
        : []),
    ];
  };

  /** The address the view committed last: the tabs keep its filters when they switch the view. */
  const [committedQuery, setCommittedQuery] = createSignal(state.query);
  onMount(() => {
    if (window.location.pathname === spaceHref) setCommittedQuery(window.location.search.slice(1));
    const follow = (href: string) => {
      const url = new URL(href, window.location.origin);
      if (url.pathname === spaceHref) setCommittedQuery(url.search.slice(1));
    };
    const onCommitted = (event: Event) => {
      if (event instanceof CustomEvent && event.detail?.history === "none") follow(event.detail.href);
    };
    window.addEventListener(SPACES_DETAIL_NAVIGATION_EVENT, onCommitted);
    onCleanup(() => window.removeEventListener(SPACES_DETAIL_NAVIGATION_EVENT, onCommitted));
    onCleanup(
      listenPopState(({ url }) => {
        if (active.owns(url)) follow(url.href);
      }),
    );
  });
  const viewHref = (id: View) => {
    const params = new URLSearchParams(committedQuery());
    params.set("view", id);
    params.delete("item");
    params.delete("occurrence");
    return `${spaceHref}?${params}`;
  };
  const viewLabel = (id: View) => ({ list: t.list, table: t.table, kanban: t.kanban, calendar: t.calendar })[id];

  // The active tab names the count of the committed view. Its filters occupy the row below.
  const head = (count?: () => number | undefined) => (
    <Bar
      // The Space is named once: by its current entry in the sidebar, and by the shell's bar on the phone (review
      // 26.11., "say it once"); the head holds its views. For assistive technology the page still names itself once
      // (axe page-has-heading-one): a visually hidden h1 with the Space's name, which takes no place (space-head.port.css).
      start={
        <>
          <Canvas label={state.space.name}>
            <h1 class="sr-only sp-h1">{state.space.name}</h1>
          </Canvas>
          <Tabs
            label={t.headViews}
            items={VIEWS.map((entry) => ({
              label: viewLabel(entry.id),
              icon: entry.icon,
              href: viewHref(entry.id),
              current: entry.id === view(),
              count: entry.id === view() ? count?.() : undefined,
              onNavigate: ({ url }) => {
                detail.cancelPending();
                return open(url);
              },
            }))}
          />
        </>
      }
      end={
        <>
          <Show when={props.people.length > 0}>
            {/* The first people and "+n" for the rest; the Space menu names all of them. On the phone they leave the
                head, so its four views stand whole in its row (mockup v6, frame "list" at 390; space-head.port.css). */}
            {/* k2b-ui gap: initials take the first two words ("CA" for "Christopher Alexander Montgomery III") and split an emoji. */}
            <Canvas label={t.headPeople}>
              <span class="sp-people">
                <Avatar.Stack
                  people={props.people.map((person) => ({
                    name: person.displayName,
                    image: person.kind === "user" ? cloudAvatarSource(person.id, person.avatarHash) : undefined,
                  }))}
                  max={4}
                  label={t.headPeople}
                />
              </span>
            </Canvas>
          </Show>
          <Menu hosted label={t.headSpaceMenu} items={spaceMenu()} />
        </>
      }
    />
  );

  return (
    <ActiveView.Provider value={active}>
      <Workspace
        sidebar={
          <SpacesNav
            nav={nav}
            label={state.space.name}
            primary={state.canWrite ? createAction() : null}
            menu={{ label: t.headSpaceMenu, items: spaceMenu() }}
          />
        }
        // Design pass (25.11.): a detail is useful or absent; nothing stands in its place while no item is open.
        head={view() === "calendar" ? head() : undefined}
        primary={
          // The phone's main action belongs to the page in view (coordinator, 26.11.): an open item is its own page with
          // back, its title and its deeds in its head, so the list's "New task" leaves with the list and comes back with it.
          // Workspace shows `primary` only on the phone; the head's create menu stays on wider screens.
          state.canWrite && !detail.open() ? createAction() : undefined
        }
      >
        <Show keyed when={view()}>
          {(id) => <RememberSpace spaceId={state.space.id} view={id} />}
        </Show>
        <SpaceLiveEvents
          spaceId={state.space.id}
          initialCursor={state.eventCursor}
          snapshotDay={state.snapshotDay}
          dateConfig={props.dateConfig}
        />
        <Pane.Split scrollKey={`spaces-stack-${view()}-${state.space.id}`}>
          <Show when={view() === "list" || view() === "table"}>
            <ItemsPane
              registerRows={registerRows}
              head={head}
              space={state.space}
              currentView={view() === "table" ? "table" : "list"}
              filter={route().filter}
              initialItemsResult={shown().itemsResult}
              itemLinkBaseUrl={route().itemLinkBaseUrl}
              selectedItemId={shown().selectedItemDetail?.item.id ?? ""}
              dateConfig={props.dateConfig}
              canWrite={state.canWrite}
              currentUserId={state.currentUserId}
            />
          </Show>
          <Show when={view() === "kanban"}>
            <BoardPane
              head={head}
              space={state.space}
              filter={route().filter}
              baseUrl={route().itemLinkBaseUrl}
              wormholes={shown().wormholes}
              initialBuckets={shown().kanbanBuckets}
              foldedColumns={state.settings.foldedColumns}
              selectedItemId={shown().selectedItemDetail?.item.id ?? ""}
              dateConfig={props.dateConfig}
              canWrite={state.canWrite}
              currentUserId={state.currentUserId}
            />
          </Show>
          <Show when={view() === "calendar"}>
            <SpacesCalendarRoute
              onCreateReady={(choose) => setCalendarChoose(() => choose)}
              controller={(controller) => setCalendarController(() => controller)}
              space={state.space}
              baseUrl={route().itemLinkBaseUrl}
              columns={state.space.columns}
              tags={state.space.tags}
              templates={state.space.templates}
              initialState={{
                view: shown().calendarView,
                date: shown().calendarDate,
                filter: shown().calendarFilter,
                range: shown().calendarRange,
                items: shown().calendarItems,
                firstPicture: shown().calendarFirstPicture,
                tray: shown().calendarTray,
                overdue: shown().calendarOverdue,
              }}
              place={readCalendarPlace(
                new URL(`http://spaces.local/?${shown().query}`),
                { step: shown().calendarView, hourHeight: state.calendarHourHeight },
                props.dateConfig,
              )}
              now={state.snapshotAt ?? shown().calendarDate}
              selectedItemId={selectedCalendarEventId(shown())}
              dateConfig={props.dateConfig}
              canWrite={state.canWrite}
              currentUserId={state.currentUserId}
            />
          </Show>
          {detail.open() ? (
            <ItemDetailPane
              route={detail}
              space={state.space}
              spaceName={state.space.name}
              steppable={view() !== "calendar"}
              currentUserId={state.currentUserId}
              dateConfig={props.dateConfig}
              canWrite={state.canWrite}
              mailIntegrationAvailable={props.mailIntegrationAvailable}
              now={state.snapshotAt}
            />
          ) : undefined}
        </Pane.Split>
      </Workspace>
    </ActiveView.Provider>
  );
}

/** The calendar names a generated occurrence by its series and start. */
const selectedCalendarEventId = (state: OkWorkspaceState) => {
  const detail = state.selectedItemDetail;
  if (!detail) return "";
  const recurring = detail.recurringContext;
  return recurring ? (recurring.isOverride ? detail.item.id : `${recurring.seriesItemId}:${recurring.recurrenceId}`) : detail.item.id;
};
