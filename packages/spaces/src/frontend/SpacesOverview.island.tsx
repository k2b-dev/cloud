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
  Canvas,
  confirm,
  Empty,
  Failed,
  HeadSearch,
  Icon,
  Loading,
  Menu,
  Pane,
  Tabs,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { spaceCommandMessages } from "../commands";
import type { OverviewView } from "../overview-contracts";
import SpacesNav, { SPACE_MARK_ICON, useSpacesNav } from "./_components/spaces-nav";
import { setItemCompleted } from "./[id]/_components/shared/completion";
import type { SidebarSpace } from "./[id]/_components/sidebar/spaces-navigation";
import { invalidateSpacesData, subscribeToSpacesDataInvalidation } from "./[id]/_components/workspace/workspace-events";
import { readResponseError } from "./lib/response";
import { type GroupKey, groupWork, nowIndex, type WorkEntry } from "./my-work-groups";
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
  /** The server's time, so the server and the first browser render show the same groups, now line and times. */
  now: string;
};

const VIEWS = ["mine", "today", "upcoming"] as const;
const viewHref = (view: OverviewView) => (view === "mine" ? "/app/spaces" : `/app/spaces?view=${view}`);
/** Stands for the item's title in an activity message, a sign no title or message contains (Unicode private use). */
const TITLE_SLOT = "\u{E000}";
/** The quotes the catalogs put around a title, right before and right after its slot. */
const OPENING_QUOTE = /[“„"«]$/u;
const CLOSING_QUOTE = /^[”“"»]/u;
/** A stored colour goes into a style only as a hex colour (#4367). */
const hex = (value: string | null | undefined) => (value && /^#[0-9a-f]{3,8}$/i.test(value) ? value : undefined);
const userAvatar = (id: string | null, hash: string | null) =>
  id && hash ? `/api/accounts/users/${encodeURIComponent(id)}/avatar?rev=${encodeURIComponent(hash)}` : undefined;
const itemHref = (item: WorkRow) => `/app/spaces/${item.space}?item=${item.id}`;
const keyOf = (item: WorkRow) => `${item.space}/${item.id}`;

/**
 * Spaces home ("My work"): the work that waits for this person, grouped as a day (Overdue, Today with the now line,
 * This week, Later), and what others did lately beside it. The address holds the view; reload and back show the same.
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

  // The page's moment: the server's at first (so both renders agree), then the clock, a minute at a time. The now line
  // has no height, so moving it moves nothing else.
  const [now, setNow] = createSignal(props.initialWork.day?.at ?? props.now);
  const selectView = (next: OverviewView) => {
    if (view() === next) return;
    setView(next);
    navigate(viewHref(next), { scroll: "preserve" });
  };
  onMount(() => {
    const clock = setInterval(() => setNow(new Date().toISOString()), 60_000);
    onCleanup(() => clearInterval(clock));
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
  // back to its symbol (the mockup's search icon). As a head search it gives way on the phone, where the shell's bar opens it.
  const [searchWords, setSearchWords] = createSignal("");
  const openSearch = (query: string) => {
    openGlobalSearch({ scope: { appId: "spaces", label: "Spaces", icon: "ti ti-layout-kanban" }, ...(query ? { query } : {}) });
    setSearchWords("");
  };
  const viewLabel = (id: OverviewView) => (id === "mine" ? t().forMe : id === "today" ? t().today : t().upcomingView);
  const emptyText = () => (view() === "mine" ? t().nothingAssigned : view() === "today" ? t().nothingToday : t().nothingUpcoming);
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);

  // ── the list ──
  // For me holds the reader's tasks and events (`kinds: "work"`), so every view groups its own rows.
  const groups = createMemo(() => {
    const current = activeWork();
    return current ? groupWork(current.rows, now(), props.dateConfig) : [];
  });
  const spaceOf = (item: WorkRow) => activeWork()?.spaces[item.space] ?? { name: "" };
  /** Ticked off here: the row stays, struck through, until the view is read again. */
  const [done, setDone] = createSignal<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = createSignal<ReadonlySet<string>>(new Set());
  const toggle = (set: ReadonlySet<string>, key: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  };
  /** The claims a completion here ended (a completion ends any claim): a reopen then names none; a new claim counts again. */
  const [released, setReleased] = createSignal<ReadonlySet<string>>(new Set());
  const complete = async (item: WorkRow, completed: boolean): Promise<void> => {
    const key = keyOf(item);
    // while a change is on its way a second press waits
    if (busy().has(key)) return;
    // A claim guards completion, as in the Space's list: the reader's own goes along, someone else's is taken over only
    // after one question; declining changes nothing.
    const held = item.claim && !released().has(item.claim.id) ? item.claim : undefined;
    const name = held?.by;
    if (name) {
      const agreed = await confirm({
        title: t().takeOverTitle,
        description: completed ? t().takeOverAndComplete({ name }) : t().takeOverAndReopen({ name }),
        confirm: completed ? t().takeOverAndCompleteAction : t().takeOverAndReopenAction,
        cancel: t().cancel,
      });
      if (!agreed) return;
    }
    setBusy((set) => toggle(set, key, true));
    try {
      await setItemCompleted(
        {
          spaceId: item.space,
          itemId: item.id,
          completed,
          ...(held ? { claimId: held.id, ...(name ? { force: true as const } : {}) } : {}),
        },
        t().actionFailed,
      );
      // the server ends the claim on a completion and on a take-over; a reopen under the reader's own claim keeps it
      if (held && (completed || name)) setReleased((set) => toggle(set, held.id, true));
      setDone((set) => toggle(set, key, completed));
      toast(completed ? t().completedItem({ title: item.title }) : t().reopenedItem({ title: item.title }), {
        status: "ok",
        undo: completed ? () => complete(item, false) : undefined,
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : t().actionFailed, { status: "bad", retry: () => complete(item, completed) });
    } finally {
      setBusy((set) => toggle(set, key, false));
    }
  };
  const claim = async (item: WorkRow): Promise<void> => {
    try {
      const response = await apiClient[":id"].items[":itemId"].claim.$post({
        param: { id: item.space, itemId: item.id },
        json: { claimId: crypto.randomUUID() },
      });
      if (!response.ok) throw new Error(await readResponseError(response, t().actionFailed));
      toast(t().onItDone({ title: item.title }), { status: "ok" });
      void invalidateSpacesData().catch(() => undefined);
    } catch (error) {
      toast(error instanceof Error ? error.message : t().actionFailed, { status: "bad", retry: () => claim(item) });
    }
  };

  const fmt = (options: Intl.DateTimeFormatOptions, value: Date, timeZone = "UTC") =>
    new Intl.DateTimeFormat(locale(), { ...options, timeZone }).format(value);
  /** A calendar day as a neutral noon, so its weekday and number never move with a time zone. */
  const noon = (day: string) => new Date(`${day}T12:00:00Z`);
  /** "Thu 26": the weekday and the day of the month, as the mockup's time column writes a day of this week. */
  const weekdayDay = (day: string) => `${fmt({ weekday: "short" }, noon(day))} ${fmt({ day: "numeric" }, noon(day))}`;
  /** "14 Dec": a later day. */
  const dayMonth = (day: string) =>
    new Intl.DateTimeFormat(locale().startsWith("en") ? "en-GB" : locale(), { day: "numeric", month: "short", timeZone: "UTC" }).format(
      noon(day),
    );
  const time = (value: string) => dates.formatTime(value, props.dateConfig);
  const when = (entry: WorkEntry, group: GroupKey) => {
    if (!entry.day) return t().noDate;
    if (group === "today") {
      const at = entry.item.starts ?? (entry.at !== null ? entry.item.due : null);
      return at ? time(at) : t().allDay;
    }
    return group === "later" ? dayMonth(entry.day) : weekdayDay(entry.day);
  };
  /** The phone has no time column: the row's meta line starts with this. */
  const phoneWhen = (entry: WorkEntry, group: GroupKey) => (group === "overdue" ? t().daysLate({ count: entry.late }) : when(entry, group));
  const meta = (entry: WorkEntry, group: GroupKey) => {
    const item = entry.item;
    if (entry.event) {
      const span =
        group === "today"
          ? item.ends
            ? t().until({ time: time(item.ends) })
            : ""
          : item.starts
            ? `${time(item.starts)}${item.ends ? `–${time(item.ends)}` : ""}`
            : "";
      return [span, item.place].filter(Boolean).join(" · ");
    }
    return [item.status, (item.tags ?? []).join(", ")].filter(Boolean).join(" · ");
  };
  const groupLabel = (key: GroupKey) =>
    key === "overdue" ? t().overdueGroup : key === "today" ? t().today : key === "week" ? t().thisWeek : t().later;
  const people = (item: WorkRow) => {
    const known = item.people ?? [];
    // Avatar.Stack counts "+n" from the list it gets: the people the server did not send stand in by count only.
    const rest = item.more ?? 0;
    return {
      list: [...known, ...Array.from({ length: rest }, () => ({ name: "" }))],
      label: t().people({ names: known.map((person) => person.name).join(", "), more: rest }),
    };
  };

  const isDone = (item: WorkRow) => done().has(keyOf(item));
  const isBusy = (item: WorkRow) => busy().has(keyOf(item));
  const spaceStyle = (color: string | undefined) => ({ "--xp-c": hex(color) });

  // ── the activity ──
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
    return labels[entry.action] ?? text.activityOther({ action: entry.action.replaceAll(".", " ") });
  };
  const activityHref = (entry: ActivityItem) =>
    entry.item ? `/app/spaces/${entry.space.id}?item=${entry.item.id}` : `/app/spaces/${entry.space.id}`;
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
                count: number(counts()[id]),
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
      <Pane label={t().myWork}>
        {/* EXPERIMENT XP (29.11., approved by the maintainer for this one screen only): the body is the approved
            mockup's markup and CSS ported nearly 1:1 (spaces-v2-mockup v6, "My work"; styles in styles/my-work.css).
            @k2b/ui gives only the frame, behaviour and tokens here; the v2 composition rules do not apply inside. */}
        <Canvas label={t().myWork} height="fill">
          <div class="xp-mw">
            <div class="xp-split">
              <div class="xp-lpane">
                <Show
                  when={activeWork()}
                  fallback={
                    <Show when={work.error()} fallback={<Loading rows={5} lines={2} />}>
                      {(error) => <Failed text={`${t().workLoadFailed}: ${error().message}`} onRetry={() => void work.refresh()} />}
                    </Show>
                  }
                >
                  <Show when={groups().length > 0} fallback={<Empty icon="circle-check" text={`${emptyText()}. ${t().allCaughtUp}`} />}>
                    <For each={groups()}>
                      {(group) => (
                        <section class="xp-grp" aria-labelledby={`xp-gh-${group.key}`}>
                          <h3 class="xp-gh" classList={{ "xp-bad": group.key === "overdue" }} id={`xp-gh-${group.key}`}>
                            {groupLabel(group.key)}
                            {/* For me counts every overdue task of the reader, also those on a later page */}
                            <em>
                              {number(
                                group.key === "overdue" && view() === "mine"
                                  ? Math.max(firstPage()?.day?.overdue ?? 0, group.entries.length)
                                  : group.entries.length,
                              )}
                            </em>
                            <Show when={group.day}>
                              {(day) => <span class="xp-d">{`${weekdayDay(day())} ${fmt({ month: "short" }, noon(day()))}`}</span>}
                            </Show>
                          </h3>
                          <ul class="xp-lst">
                            <For each={group.entries}>
                              {(entry, index) => (
                                <>
                                  <Show when={group.key === "today" && index() === nowIndex(group.entries, now())}>
                                    <li class="xp-now" aria-label={`${t().now} ${time(now())}`}>
                                      <b aria-hidden="true">{time(now())}</b>
                                    </li>
                                  </Show>
                                  <li class="xp-it" classList={{ "xp-past": entry.past, "xp-done": isDone(entry.item) }}>
                                    <span class="xp-when" classList={{ "xp-bad": group.key === "overdue" }}>
                                      {when(entry, group.key)}
                                    </span>
                                    <Show
                                      when={!entry.event}
                                      fallback={
                                        <span class="xp-evm" style={spaceStyle(spaceOf(entry.item).color)}>
                                          <Icon name="calendar-event" />
                                        </span>
                                      }
                                    >
                                      <button
                                        type="button"
                                        class="xp-tick"
                                        aria-pressed={isDone(entry.item)}
                                        aria-label={t().completeItem({ title: entry.item.title })}
                                        // a reader may not tick it off: it shows its state, closed; a change on its way waits
                                        disabled={entry.item.readOnly}
                                        aria-busy={isBusy(entry.item) ? "true" : undefined}
                                        onClick={() => void complete(entry.item, !isDone(entry.item))}
                                      >
                                        <Icon name="check" />
                                      </button>
                                    </Show>
                                    <div class="xp-tm">
                                      <a class="xp-t" href={itemHref(entry.item)}>
                                        {entry.item.title}
                                      </a>
                                      <span class="xp-meta">
                                        <span class="xp-show-p">
                                          {phoneWhen(entry, group.key)} · {spaceOf(entry.item).name}
                                          {meta(entry, group.key) ? " · " : ""}
                                        </span>
                                        {meta(entry, group.key)}
                                      </span>
                                    </div>
                                    <span class="xp-sp">
                                      <span class="xp-mark" style={spaceStyle(spaceOf(entry.item).color)}>
                                        <Icon name={SPACE_MARK_ICON} />
                                      </span>
                                      <span>{spaceOf(entry.item).name}</span>
                                    </span>
                                    <span class="xp-people">
                                      <Show when={people(entry.item).list.length > 0}>
                                        <Avatar.Stack people={people(entry.item).list} max={3} label={people(entry.item).label} />
                                      </Show>
                                    </span>
                                    <span class="xp-urg">
                                      <Show when={entry.item.urgency}>
                                        <span
                                          class="xp-state"
                                          classList={{
                                            "xp-bad": entry.item.urgency === "urgent",
                                            "xp-warn": entry.item.urgency === "high",
                                          }}
                                        >
                                          <span class="xp-dot" />
                                          {entry.item.urgency === "urgent" ? t().urgent : t().high}
                                        </span>
                                      </Show>
                                    </span>
                                    <span class="xp-acts">
                                      <Show when={!entry.event && !entry.item.readOnly && !isDone(entry.item)}>
                                        <Button icon="player-play" onClick={() => void claim(entry.item)}>
                                          {t().onIt}
                                        </Button>
                                      </Show>
                                      <Menu
                                        label={t().moreFor({ title: entry.item.title })}
                                        items={[
                                          { label: t().open, icon: "arrow-up-right", href: itemHref(entry.item) },
                                          ...(!entry.event && !entry.item.readOnly
                                            ? [
                                                ...(isDone(entry.item)
                                                  ? []
                                                  : [{ label: t().onIt, icon: "player-play", onClick: () => claim(entry.item) }]),
                                                {
                                                  label: isDone(entry.item) ? t().reopen : t().complete,
                                                  icon: isDone(entry.item) ? "arrow-back-up" : "check",
                                                  onClick: () => complete(entry.item, !isDone(entry.item)),
                                                },
                                              ]
                                            : []),
                                        ]}
                                      />
                                    </span>
                                  </li>
                                </>
                              )}
                            </For>
                            <Show when={group.key === "today" && nowIndex(group.entries, now()) === group.entries.length}>
                              <li class="xp-now" aria-label={`${t().now} ${time(now())}`}>
                                <b aria-hidden="true">{time(now())}</b>
                              </li>
                            </Show>
                          </ul>
                        </section>
                      )}
                    </For>
                    {/* the work's end: how much of the count it shows, and the next page */}
                    <Show when={work.hasMore() && !workPageError()}>
                      <div class="xp-more-w">
                        <span>
                          {t().shownOf({
                            shown: number(activeWork()?.rows.length ?? 0),
                            total: number(counts()[view()]),
                          })}
                        </span>
                        <button type="button" class="xp-more-l" disabled={work.loadingMore()} onClick={() => void loadMoreWork()}>
                          {t().loadMore}
                        </button>
                      </div>
                    </Show>
                    <Show when={workPageError()}>{(message) => <Failed text={message()} onRetry={() => void loadMoreWork()} />}</Show>
                  </Show>
                </Show>
                <div class="xp-reserve" />
              </div>
              {/* Others' activity is secondary: a side column only while it has something to show (a failure included). */}
              <Show when={activityItems().length > 0 || activityError() || activity.loading()}>
                <aside class="xp-aside" aria-labelledby="xp-act-h">
                  <h3 id="xp-act-h">{t().activity}</h3>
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
                    <ol class="xp-tl">
                      <For each={activityItems()}>
                        {(entry) => (
                          <li class="xp-tli">
                            <Avatar
                              name={entry.actor.displayName}
                              image={entry.actor.kind === "user" ? userAvatar(entry.actor.id, entry.actor.avatarHash) : undefined}
                              decorative
                            />
                            <div>
                              <p>
                                {(() => {
                                  const title = entry.item?.title ?? String(entry.metadata.itemTitle ?? "");
                                  const parts = title ? activityDescription(entry, TITLE_SLOT).split(TITLE_SLOT) : [];
                                  const [before, after] = parts.length === 2 ? parts : [];
                                  return (
                                    <>
                                      <b>{entry.actor.displayName}</b>{" "}
                                      {before === undefined || after === undefined ? (
                                        activityDescription(entry)
                                      ) : (
                                        <>
                                          {before.replace(OPENING_QUOTE, "")}
                                          <a class="xp-obj" href={activityHref(entry)}>
                                            <span class="xp-mark" style={{ "--xp-c": hex(entry.space.color) }}>
                                              <Icon name={SPACE_MARK_ICON} />
                                            </span>
                                            {title}
                                          </a>
                                          {after.replace(CLOSING_QUOTE, "")}
                                        </>
                                      )}
                                      {entry.occurrenceCount > 1 ? ` ×${entry.occurrenceCount}` : ""}
                                    </>
                                  );
                                })()}
                              </p>
                              <small>
                                {dates.formatDateTimeRelative(entry.lastOccurredAt, { ...props.dateConfig, base: props.now })} ·{" "}
                                {entry.space.name}
                              </small>
                            </div>
                          </li>
                        )}
                      </For>
                    </ol>
                    <Show when={pageError()}>{(message) => <Failed text={message()} onRetry={() => void loadMoreActivity()} />}</Show>
                    <Show when={activity.hasMore() && !pageError()}>
                      <button type="button" class="xp-more-l" disabled={activity.loadingMore()} onClick={() => void loadMoreActivity()}>
                        {activity.loadingMore() ? t().loadingMoreActivity : t().showMore}
                      </button>
                    </Show>
                  </Show>
                </aside>
              </Show>
            </div>
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  );
}
