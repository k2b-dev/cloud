import { openCommand } from "@k2b/cloud/browser/commands";
import { openGlobalSearch } from "@k2b/cloud/browser/search";
import { listenPopState, navigate } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import { query as queries } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Chip,
  confirm,
  Digest,
  Empty,
  Failed,
  HeadSearch,
  List,
  Loading,
  Mark,
  NowLine,
  nowIndex,
  Pane,
  Row,
  Section,
  Tabs,
  Text,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { formatDeadline } from "@/presentation/deadline";
import { spaceCommandMessages } from "../commands";
import type { OverviewView } from "../overview-contracts";
import SpacesNav, { SPACE_MARK_ICON, useSpacesNav } from "./_components/spaces-nav";
import { setItemCompleted } from "./[id]/_components/shared/completion";
import type { SidebarSpace } from "./[id]/_components/sidebar/spaces-navigation";
import { invalidateSpacesData, subscribeToSpacesDataInvalidation } from "./[id]/_components/workspace/workspace-events";
import { readResponseError } from "./lib/response";
import { overviewMessages } from "./overview-messages";
import { toWorkPage, type WorkPage, type WorkRow } from "./overview-rows";
import { createSpaceCommands } from "./space-commands";

type ActivityItem = {
  id: string;
  space: { id: string; name: string; color: string };
  item: { id: string; title: string } | null;
  actor: { kind: "user" | "service_account" | "system"; id: string | null; displayName: string; avatarHash: string | null };
  action: string;
  metadata: Record<string, unknown>;
  occurrenceCount: number;
  createdAt: string;
  lastOccurredAt: string;
};
type ActivityPage = { data: ActivityItem[]; nextCursor: string | null };
type Props = {
  spaces: SidebarSpace[];
  canCreate?: boolean;
  initialView: OverviewView;
  initialPinnedSpaceIds: string[];
  /** The Spaces opened last, newest first, from the settings cookie. */
  recentSpaceIds: string[];
  /** The reachable Spaces the server did not send; "+n more" counts them. */
  unlistedSpaceCount: number;
  /** My work as its rows render it (`toWorkPage`): what the browser parses before it hydrates. */
  initialWork: WorkPage;
  initialActivity: { items: ActivityItem[]; nextCursor: string | null };
  initialActivityError: string | null;
  dateConfig: DateContext;
  /** The server's time, so the server and the first browser render show the same activity times. */
  now: string;
};

const VIEWS = ["mine", "today", "upcoming"] as const;
const viewHref = (view: OverviewView) => (view === "mine" ? "/app/spaces" : `/app/spaces?view=${view}`);
const priorityStatus = { urgent: "bad", high: "warn" } as const;
/** Stands for the item's title in an activity message, a sign no title or message contains (Unicode private use). */
const TITLE_SLOT = "";
/** The quotes the catalogs put around a title, right before and right after its slot. */
const OPENING_QUOTE = /[“„"«]$/u;
const CLOSING_QUOTE = /^[”“"»]/u;

/**
 * Spaces home on v2: the work that waits for this person in three views, and what changed lately in their Spaces
 * beside it (below it on the phone). The address holds the view; reload and back show the same.
 */
export default function SpacesOverview(props: Props) {
  createSpaceCommands({ dateConfig: props.dateConfig });
  const locale = useLocale();
  const t = () => overviewMessages.resolve([locale()]).t;
  const toast = useToast();
  const [view, setView] = createSignal<OverviewView>(props.initialView);
  const [initialActivityError, setInitialActivityError] = createSignal(props.initialActivityError);
  // A view's first page carries the counts and the day; "Load more" adds the next page of rows until the list holds
  // every row its count counts. A refresh reloads the pages shown.
  const work = queries.createInfinite<OverviewView, WorkPage, number>({
    source: view,
    initial: { source: props.initialView, pages: [props.initialWork] },
    loadPage: async (next, { cursor, abortSignal }) => {
      // For me on the web is the reader's work, events included; every page asks for the same kinds as the count.
      const query =
        cursor === undefined
          ? { view: next, kinds: "work" as const, day: "true" as const }
          : { view: next, kinds: "work" as const, offset: String(cursor) };
      const response = await apiClient.overview.work.$get({ query }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readResponseError(response, t().workLoadFailed));
      return toWorkPage(await response.json());
    },
    getNextCursor: (page) => page.nextOffset,
  });
  const firstPage = () => work.pages()[0];
  const activeWork = () => {
    const first = firstPage();
    const pages = work.pages();
    return first?.view === view()
      ? { ...first, rows: pages.flatMap((page) => page.rows), spaces: Object.assign({}, ...pages.map((page) => page.spaces)) }
      : undefined;
  };
  const counts = () => firstPage()?.counts ?? props.initialWork.counts;
  // A failed later page keeps the loaded rows and says so where "Load more" stood, as the activity does.
  const [failedWorkPage, setFailedWorkPage] = createSignal<Error | null>(null);
  const loadMoreWork = async () => {
    const before = work.error();
    await work.loadMore();
    const after = work.error();
    setFailedWorkPage(after !== before ? after : null);
  };
  const workPageError = () => {
    const failed = work.error();
    return failed && failed === failedWorkPage() ? failed.message : null;
  };
  const nav = useSpacesNav({
    spaces: props.spaces,
    pinnedSpaceIds: props.initialPinnedSpaceIds,
    recentSpaceIds: props.recentSpaceIds,
    unlistedSpaceCount: props.unlistedSpaceCount,
    get myWorkCount() {
      return counts().mine;
    },
    current: { kind: "overview" },
    canCreate: props.canCreate ?? true,
  });

  const activity = queries.createInfinite<string, ActivityPage, string>({
    source: () => "spaces",
    initial: { source: "spaces", pages: [{ data: props.initialActivity.items, nextCursor: props.initialActivity.nextCursor }] },
    loadPage: async (_source, { cursor, abortSignal }) => {
      const response = await apiClient.overview.activity.$get(
        { query: { limit: "30", ...(cursor ? { cursor } : {}) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readResponseError(response, t().activityLoadFailed));
      setInitialActivityError(null);
      return response.json();
    },
    getNextCursor: (page) => page.nextCursor,
  });
  const activityItems = createMemo(() => activity.pages().flatMap((page) => page.data));
  // A failed older page keeps the loaded rows and says so where "Load more" stood; any other failure stands in place of
  // the rows.
  const [failedPage, setFailedPage] = createSignal<Error | null>(null);
  const loadMoreActivity = async () => {
    const before = activity.error();
    await activity.loadMore();
    const after = activity.error();
    setFailedPage(after !== before ? after : null);
  };
  const pageError = () => {
    const failed = activity.error();
    return failed && failed === failedPage() ? failed.message : null;
  };
  const activityError = () => (pageError() ? null : (activity.error()?.message ?? initialActivityError()));
  const reloadActivity = () => {
    setInitialActivityError(null);
    void activity.refresh();
  };

  const selectView = (next: OverviewView) => {
    if (view() === next) return;
    setView(next);
    navigate(viewHref(next), { scroll: "preserve" });
  };
  onMount(() => {
    onCleanup(
      subscribeToSpacesDataInvalidation(["view"], async () => {
        await Promise.all([work.refresh(), activity.refresh()]);
      }),
    );
    onCleanup(
      listenPopState(({ url }) => {
        const value = url.searchParams.get("view");
        setView(value === "today" || value === "upcoming" ? value : "mine");
      }),
    );
  });

  /** A failed command (the Space no longer allows it, or the request failed) says so; the person starts it again. */
  const composeTask = (): Promise<void> =>
    openCommand("spaces.task.compose", {})
      .then(() => undefined)
      .catch((error: unknown) => {
        toast(error instanceof Error && error.message ? error.message : spaceCommandMessages.resolve([locale()]).t.failed, {
          status: "bad",
          retry: composeTask,
        });
      });
  // The head's search hands its words to the search of Spaces, which finds Spaces, tasks and events; the field folds
  // back to its symbol. As a head search it gives way on the phone, where the shell's bar opens it.
  const [searchWords, setSearchWords] = createSignal("");
  const openSearch = (query: string) => {
    openGlobalSearch({ scope: { appId: "spaces", label: "Spaces", icon: "ti ti-layout-kanban" }, ...(query ? { query } : {}) });
    setSearchWords("");
  };

  const viewLabel = (id: OverviewView) => (id === "mine" ? t().forMe : id === "today" ? t().today : t().upcomingView);
  const emptyText = () => (view() === "mine" ? t().nothingAssigned : view() === "today" ? t().nothingToday : t().nothingUpcoming);
  const priorityLabel = (priority: NonNullable<WorkRow["urgency"]>) => ({ urgent: t().urgent, high: t().high })[priority];

  const activityDescription = (entry: ActivityItem, slot?: string) => {
    const text = t();
    const title = slot ?? entry.item?.title ?? String(entry.metadata.itemTitle ?? entry.space.name);
    const params = { title, space: entry.space.name };
    const labels: Record<string, string> = {
      "space.created": text.activityCreatedSpace({ space: entry.space.name }),
      "space.updated": text.activityUpdatedSpace({ space: entry.space.name }),
      "task.created": text.activityCreatedTask(params),
      "event.created": text.activityCreatedEvent(params),
      "task.updated": text.activityUpdatedTask(params),
      "event.updated": text.activityUpdatedEvent(params),
      "task.completed": text.activityCompletedTask(params),
      "task.claimed": text.activityClaimed(params),
      "task.released": text.activityReleased(params),
      "task.taken_over": text.activityTakenOver({
        ...params,
        from: typeof entry.metadata.fromName === "string" ? entry.metadata.fromName : text.activityFormerHolder,
      }),
      "task.progress": text.activityProgress(params),
      "task.reopened": text.activityReopenedTask(params),
      "event.completed": text.activityCompletedEvent(params),
      "event.reopened": text.activityReopenedEvent(params),
      "task.deleted": text.activityDeletedTask(params),
      "event.deleted": text.activityDeletedEvent(params),
      "item.moved": text.activityMoved(params),
      "comment.created": text.activityCommented(params),
      "item.assignees.updated": text.activityAssignees(params),
      "item.tags.updated": text.activityTags(params),
      "comment.updated": text.activityCommentUpdated(params),
      "comment.deleted": text.activityCommentDeleted(params),
      "checklist.created": text.activityChecklistCreated(params),
      "checklist.updated": text.activityChecklistUpdated(params),
      "checklist.completed": text.activityChecklistCompleted(params),
      "checklist.reopened": text.activityChecklistReopened(params),
      "checklist.deleted": text.activityChecklistDeleted(params),
    };
    return labels[entry.action] ?? text.activityOther({ action: entry.action.replaceAll(".", " "), space: entry.space.name });
  };
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  /** The day comes with every first page from the server, so the groups stand from the first paint and count from then. */
  const day = () => firstPage()?.day ?? props.initialWork.day;
  /** The day an entry belongs to: an all-day due date as it is, else its start or due moment in the reader's zone. */
  const dayOf = (item: WorkRow) => {
    const when = item.starts ?? item.due;
    if (!when) return undefined;
    return /^\d{4}-\d{2}-\d{2}$/.test(when) ? when : dates.formatDateKey(when, props.dateConfig);
  };
  /** Overdue, Today, This week (to the week's end), Later; an entry without a date stands under Later. */
  const groups = (items: WorkRow[]) => {
    const now = new Date(day()?.at ?? props.now);
    const todayKey = dates.formatDateKey(now, props.dateConfig);
    const weekEnd = dates.formatDateKey(dates.addDays(dates.startOfWeek(now, props.dateConfig), 7, props.dateConfig), props.dateConfig);
    const order = ["overdue", "today", "week", "later"] as const;
    const of = (item: WorkRow): (typeof order)[number] => {
      const key = dayOf(item);
      return !key ? "later" : key < todayKey ? "overdue" : key === todayKey ? "today" : key < weekEnd ? "week" : "later";
    };
    // Each group reads in the order of time (Today is a time line); an entry without a date stands last.
    const moment = (item: WorkRow) => Date.parse(item.starts ?? item.due ?? "") || Number.POSITIVE_INFINITY;
    return order
      .map((id) => {
        const rows = items.filter((item) => of(item) === id);
        return { id, rows: [...rows].sort((a, b) => (moment(a) === moment(b) ? 0 : moment(a) < moment(b) ? -1 : 1)) };
      })
      .filter((group) => group.rows.length > 0);
  };
  const groupTitle = (id: "overdue" | "today" | "week" | "later") =>
    ({ overdue: t().overdueGroup, today: t().today, week: t().thisWeek, later: t().later })[id];
  /** Today's rows show their time of day (a span for an event); the other groups their day. */
  /** When, as a row says it in its group: today its time, this week and overdue its weekday ("Thu 26"), later its date. */
  const whenLabel = (group: "overdue" | "today" | "week" | "later", item: WorkRow) => {
    if (group === "today") return timeOfDay(item);
    const key = dayOf(item);
    if (!key) return undefined;
    // A calendar day, formatted on a neutral clock from its parts, never as an instant.
    const [year = 1970, month = 1, date = 1] = key.split("-").map(Number);
    const noon = new Date(Date.UTC(year, month - 1, date, 12));
    const thisYear = String(new Date(day()?.at ?? props.now).getUTCFullYear());
    const parts = new Intl.DateTimeFormat(locale(), {
      timeZone: "UTC",
      ...(group === "later" ? { day: "numeric", month: "short" } : { weekday: "short", day: "numeric" }),
      ...(key.slice(0, 4) !== thisYear ? { year: "numeric" as const } : {}),
    }).formatToParts(noon);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((each) => each.type === type)?.value.replace(/\.$/, "");
    // The weekday leads ("Thu 26", "Do 26"); a later day reads as its date ("14 Dec").
    return [group === "later" ? undefined : part("weekday"), part("day"), part("month"), part("year")].filter(Boolean).join(" ");
  };
  /** The faces the row shows and "+n" for the rest: the row carries the faces and how many more there are. */
  /** Now, for the line between today's rows: the server's moment first, so its picture and the first render agree. */
  const [now, setNow] = createSignal(Date.parse(props.initialWork.day?.at ?? props.now));
  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    onCleanup(() => clearInterval(timer));
  });
  const nowTime = () => dates.formatTime(new Date(now()), props.dateConfig);
  /** Where the line stands among the rows: before the first one after now; a row without a time stands after it. */
  const nowAt = (rows: WorkRow[]) =>
    nowIndex(
      rows.map((row) => Date.parse(row.starts ?? row.due ?? "") || Number.POSITIVE_INFINITY),
      now(),
    );
  /** The tasks ticked off here, until My work reads again, and those whose change is on its way. */
  const [ticked, setTicked] = createSignal<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = createSignal<ReadonlySet<string>>(new Set());
  const rowKey = (item: WorkRow) => `${item.space}/${item.id}`;
  const toggled = (set: ReadonlySet<string>, key: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  };
  /** Completes or reopens a task in its Space, as its list's tick does; My work then reads again and the task leaves. */
  const tickOff = async (item: WorkRow, done: boolean) => {
    const key = rowKey(item);
    if (saving().has(key)) return;
    // A claim guards completion, as in the Space's list: the reader's own goes along, someone else's is taken over
    // only after one question; declining changes nothing.
    const held = item.claim;
    const name = held?.by;
    if (name) {
      const agreed = await confirm({
        title: t().takeOverTitle,
        description: done ? t().takeOverAndComplete({ name }) : t().takeOverAndReopen({ name }),
        confirm: done ? t().takeOverAndCompleteAction : t().takeOverAndReopenAction,
        cancel: t().cancel,
      });
      if (!agreed) return;
    }
    const claim = held ? { claimId: held.id, ...(name ? { force: true as const } : {}) } : {};
    setSaving((set) => toggled(set, key, true));
    setTicked((set) => toggled(set, key, done));
    try {
      await setItemCompleted({ spaceId: item.space, itemId: item.id, completed: done, ...claim }, t().completeFailed);
      await invalidateSpacesData();
    } catch (error) {
      setTicked((set) => toggled(set, key, !done));
      toast(error instanceof Error ? error.message : t().completeFailed, { status: "bad" });
    } finally {
      setSaving((set) => toggled(set, key, false));
    }
  };
  const stackOf = (item: WorkRow) => [...(item.people ?? []), ...Array.from({ length: item.more ?? 0 }, () => ({ name: "" }))];
  const timeOfDay = (item: WorkRow) =>
    item.starts
      ? `${dates.formatTime(item.starts, props.dateConfig)}${item.ends ? `–${dates.formatTime(item.ends, props.dateConfig)}` : ""}`
      : item.due && !item.allDay && item.due.includes("T")
        ? dates.formatTime(item.due, props.dateConfig)
        : undefined;
  /** What someone did, as one sentence: who, then the deed with the thing's mark and name, quiet place and time. */
  const activitySentence = (entry: ActivityItem) => {
    const title = entry.item?.title ?? String(entry.metadata.itemTitle ?? "");
    // The message itself says where the title stands: it is written with a slot in the title's place, never searched
    // for the title's words. The thing's mark and name take that place and the quotes around it.
    // A Space or person may carry the slot sign in a name they chose; then anything but two parts reads as plain text.
    const parts = title ? activityDescription(entry, TITLE_SLOT).split(TITLE_SLOT) : [];
    const [before, after] = parts.length === 2 ? parts : [];
    const kind = entry.action.startsWith("event.") ? "calendar-event" : entry.action.startsWith("space.") ? SPACE_MARK_ICON : "checkbox";
    return (
      <>
        <Text weight="strong">{entry.actor.displayName}</Text>
        {" · "}
        {before === undefined || after === undefined ? (
          activityDescription(entry)
        ) : (
          <>
            {before.replace(OPENING_QUOTE, "")}
            <Mark icon={kind} color={entry.space.color} />
            <Text weight="strong">{title}</Text>
            {after.replace(CLOSING_QUOTE, "")}
          </>
        )}
        {entry.occurrenceCount > 1 ? ` ×${entry.occurrenceCount}` : ""}
      </>
    );
  };
  const activityHref = (entry: ActivityItem) =>
    entry.item ? `/app/spaces/${entry.space.id}?item=${entry.item.id}` : `/app/spaces/${entry.space.id}`;
  const avatarSrc = (entry: ActivityItem) =>
    entry.actor.kind === "user" && entry.actor.id && entry.actor.avatarHash
      ? `/api/accounts/users/${encodeURIComponent(entry.actor.id)}/avatar?rev=${encodeURIComponent(entry.actor.avatarHash)}`
      : undefined;
  return (
    <Workspace
      sidebar={<SpacesNav nav={nav} />}
      head={
        <Bar
          start={
            <Tabs
              label={t().workView}
              items={VIEWS.map((id) => ({
                label: viewLabel(id),
                count: new Intl.NumberFormat(locale()).format(counts()[id]),
                href: viewHref(id),
                current: view() === id,
                onNavigate: () => selectView(id),
              }))}
            />
          }
          end={
            <>
              <HeadSearch
                label={t().searchTitle}
                value={searchWords()}
                onInput={setSearchWords}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.isComposing) return;
                  event.preventDefault();
                  openSearch(searchWords().trim());
                }}
              />
              <Button variant="primary" icon="plus" floats onClick={() => void composeTask()}>
                {t().newTask}
              </Button>
            </>
          }
        />
      }
      primary={{ label: t().newTask, icon: "plus", onClick: () => void composeTask() }}
    >
      <Pane.Split>
        <Pane label={t().myWork} scrollKey="spaces-overview-work">
          {/* No figure above the work (approved mockup v6, frame "home"): the question is "what now", and the list
              answers it, in groups by when. One row form for tasks and events.
              k2b-ui gap (UP): row columns – a fixed time column on the left and the Space as mark + name in its own
              column; until then the time stands at the row's end and the Space in its second line.
              Row hover actions ("I'm on it", "Due", "…" in `end` with `endOnHover`) come with #4655: the people and the
              urgency must leave `end` for its cells first.
              k2b-ui gap (UP): now-line – today's time line marks the present between two rows. */}
          <Show
            when={activeWork()}
            fallback={
              <Show when={work.error()} fallback={<Loading rows={5} lines={2} />}>
                {(error) => <Failed text={`${t().workLoadFailed}: ${error().message}`} onRetry={() => void work.refresh()} />}
              </Show>
            }
          >
            {(current) => (
              <Show when={current().rows.length > 0} fallback={<Empty icon="circle-check" text={`${emptyText()}. ${t().allCaughtUp}`} />}>
                <For each={groups(current().rows)}>
                  {(group) => (
                    // Today's head says its date after the count, quietly (mockup v6 "Today 5 Mon 30 Nov", #4698 `meta`).
                    <Section
                      title={groupTitle(group.id)}
                      meta={
                        group.id === "today"
                          ? formatDeadline(dates.formatDateKey(new Date(day()?.at ?? props.now), props.dateConfig), props.dateConfig)
                          : undefined
                      }
                      // For me counts every overdue task of the reader, also those on a later page.
                      count={number(
                        group.id === "overdue" && view() === "mine" ? Math.max(day()?.overdue ?? 0, group.rows.length) : group.rows.length,
                      )}
                    >
                      <List label={groupTitle(group.id)}>
                        <For each={group.rows}>
                          {(item, index) => (
                            <>
                              {/* "Now" between today's rows by their time (#4659), as in a Space's list */}
                              <Show when={group.id === "today" && index() === nowAt(group.rows)}>
                                <NowLine time={nowTime()} datetime={new Date(now()).toISOString()} />
                              </Show>
                              <Row
                                // The item's kind on the colour of its Space.
                                // A bare kind mark, no tile. k2b-ui gap (UP): row leading mark without tile in a colour (Row `icon`
                                // takes no colour, packages/ui/src/v2/content.tsx:344).
                                icon={item.starts ? "calendar-event" : undefined}
                                // A task leads with its round tick (#4656), as in a Space's list; closed where the reader may not.
                                tick={
                                  item.starts
                                    ? undefined
                                    : {
                                        done: ticked().has(rowKey(item)),
                                        onChange: (done) => void tickOff(item, done),
                                        disabled: item.readOnly,
                                        saving: saving().has(rowKey(item)),
                                      }
                                }
                                // Where it is and its status, quiet under the title (the phone frame of the mockup; the Space's own
                                // column waits for the row columns of UP).
                                lines={[
                                  item.title,
                                  item.status
                                    ? `${current().spaces[item.space] ?? ""} · ${item.status}`
                                    : (current().spaces[item.space] ?? ""),
                                ]}
                                time={whenLabel(group.id, item)}
                                // Who has it, and urgency only where it asks for attention: High and Urgent, as dot and word.
                                end={
                                  <>
                                    <Show when={item.people?.length}>
                                      <Avatar.Stack
                                        people={stackOf(item)}
                                        label={(item.people ?? []).map((person) => person.name).join(", ")}
                                      />
                                    </Show>
                                    <Show when={item.urgency}>
                                      {(priority) => <Chip status={priorityStatus[priority()]}>{priorityLabel(priority())}</Chip>}
                                    </Show>
                                  </>
                                }
                                href={`/app/spaces/${item.space}?item=${item.id}`}
                              />
                            </>
                          )}
                        </For>
                        <Show when={group.id === "today" && nowAt(group.rows) === group.rows.length}>
                          <NowLine time={nowTime()} datetime={new Date(now()).toISOString()} />
                        </Show>
                      </List>
                    </Section>
                  )}
                </For>
                {/* The work's last row: how much of the count it shows, and the next page. */}
                <Show when={work.hasMore() && !workPageError()}>
                  <List label={viewLabel(view())}>
                    <Row
                      lines={[t().shownOf({ shown: number(current().rows.length), total: number(counts()[view()]) })]}
                      action={{
                        label: t().loadMore,
                        icon: "chevron-down",
                        disabled: work.loadingMore(),
                        onClick: () => void loadMoreWork(),
                      }}
                    />
                  </List>
                </Show>
                <Show when={workPageError()}>{(message) => <Failed text={message()} onRetry={() => void loadMoreWork()} />}</Show>
              </Show>
            )}
          </Show>
        </Pane>
        {/* Others' activity is secondary: a side column only while it has something to show (a failure included). */}
        <Show when={activityItems().length > 0 || activityError() || activity.loading()}>
          <Pane side label={t().activity} width={{ min: 300, default: 380 }} scrollKey="spaces-overview-activity">
            <Section
              title={t().activity}
              // the next page of older entries, under the rows as the section's own way on: a quiet link that slides under
              // the phone's main action as the rows do, where a bar would stand as a form's footer
              more={
                activityItems().length > 0 && activity.hasMore() && !pageError()
                  ? {
                      label: activity.loadingMore() ? t().loadingMoreActivity : t().loadMore,
                      icon: "chevron-down",
                      disabled: activity.loadingMore(),
                      onClick: () => void loadMoreActivity(),
                    }
                  : undefined
              }
            >
              <Show
                when={activityItems().length > 0}
                fallback={
                  <Show when={activityError()} fallback={<Loading rows={6} lines={2} />}>
                    {(message) => <Failed text={`${t().couldNotLoadActivity}: ${message()}`} onRetry={reloadActivity} />}
                  </Show>
                }
              >
                <Show when={activityError()}>
                  {(message) => <Failed text={`${t().couldNotLoadActivity}: ${message()}`} onRetry={reloadActivity} />}
                </Show>
                <Digest
                  label={t().activity}
                  activity={activityItems().map((entry) => ({
                    person: { name: entry.actor.displayName, image: avatarSrc(entry) },
                    text: activitySentence(entry),
                    time: dates.formatDateTimeRelative(entry.lastOccurredAt, { ...props.dateConfig, base: props.now }),
                    href: activityHref(entry),
                  }))}
                />
                <Show when={pageError()}>{(message) => <Failed text={message()} onRetry={() => void loadMoreActivity()} />}</Show>
              </Show>
            </Section>
          </Pane>
        </Show>
      </Pane.Split>
    </Workspace>
  );
}
