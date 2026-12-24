import { cloudAvatarSource } from "@k2b/cloud/account/ui";
import { Link } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { Avatar, Button, createTypedFields, DateInput, Field, Menu, Popover, type ShowToast } from "@k2b/ui/v2";
import { createMemo, createSignal, createUniqueId, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { INACTIVE_ITEM_DAYS, type SpaceColumn, type SpaceItem } from "@/contracts";
import { deadlineDayKey, isDateOnlyDeadline } from "@/presentation/deadline";
import { isTaskOverdue } from "@/task-overdue";
import type { RetryToast } from "../../../lib/feedback";
import { useSpaceMessages } from "../../messages";
import { type ClaimFields, claimTask, resolveCompletionClaim } from "../shared/claim/claim";
import { setItemCompleted, showCompletion } from "../shared/completion";
import { isInactiveTask } from "../shared/item-activity";
import { type LeavingItems, snapshotOf } from "../shared/leaving";
import { invalidateSpacesData, requestSpacesRouteNavigation } from "../workspace/workspace-events";
import { formatEstimate, itemFaces, itemPeople } from "./ItemRow";
import { scheduleDay } from "./item-list-groups";

type ItemRowProps = {
  item: SpaceItem;
  spaceId: string;
  columns: SpaceColumn[];
  isSelected: boolean;
  /** Base URL for item links (without item param) */
  baseUrl: string;
  dateConfig?: DateContext;
  canWrite: boolean;
  currentUserId: string;
  /** The list groups by day: the day stands in the group, the row shows the time of an event. */
  agenda?: boolean;
  /** Whether the list shows the item now; a filter can hide a row once it is completed or reopened. */
  isListed: (itemId: string) => boolean;
  /** Keeps a row the filters drop after a tick in view for a moment, done, before it leaves. */
  leaving: LeavingItems<SpaceItem>;
  /** The list around the rows, where focus goes on when a row with focus leaves. */
  list: () => HTMLElement | undefined;
  /** Owned by the list, so a Retry toast stays open when a refresh renders the rows again. */
  retryToast: RetryToast;
  /** The list's toast: a completion that hides the row is confirmed there, with Undo, after the row has gone. */
  toast: ShowToast;
};

/**
 * One task or event of the list, ported from the approved mockup v6 (frame "list", styles in space-list.port.css): when,
 * the tick or the event's mark, the title with its quiet note, who, how urgent, and the row's deeds on hover and focus.
 * The title opens the item beside the list. A row the filters hide after its tick stays a moment, done, and Undo puts
 * it back.
 */
export default function ItemRow(props: ItemRowProps) {
  const t = useSpaceMessages();
  /** The state the reader just set, shown from the tick until the list has it. */
  const [ticked, setTicked] = createSignal<boolean | null>(null);
  type Completion = { completed: boolean; claim: ClaimFields; previous: SpaceItem };
  const completeMutation = mutations.create<SpaceItem, Completion, Completion>({
    onBefore: (vars) => vars,
    mutation: ({ completed, claim }) =>
      setItemCompleted({ spaceId: props.spaceId, itemId: props.item.id, completed, ...claim }, t.updateFailed),
    // A row the list's filters now hide stays a moment as the reader left it; the toast confirms it and offers Undo,
    // which puts it back in place. The list owns what the rows show and the Undo.
    onSuccess: (changed, context) => {
      if (!context) return;
      const { completed, previous } = context;
      const change = { spaceId: props.spaceId, previous, changed, currentUserId: props.currentUserId, completed };
      const view = {
        leaving: props.leaving,
        isListed: props.isListed,
        refreshFailed: () => props.retryToast(t.listRefreshFailed, refreshList),
        toast: props.toast,
      };
      void showCompletion(change, view, t).then(() => setTicked(null));
    },
    onError: (err, context) => {
      setTicked(null);
      props.leaving.release(props.item.id);
      props.retryToast(err.message, () => context && void tick(context.completed, context.claim));
    },
  });
  const tick = (completed: boolean, claim: ClaimFields) => {
    const previous = snapshotOf(props.item);
    setTicked(completed);
    props.leaving.hold(previous, completed);
    return completeMutation.mutate({ completed, claim, previous });
  };
  /** A task someone else claimed asks once to take the claim over; declining changes nothing. */
  const toggleCompleted = async (completed: boolean) => {
    if (busy()) return;
    // Unticking a row that is still leaving is its Undo.
    const undo = props.leaving.undo(props.item.id);
    if (undo) return undo();
    setTicked(completed);
    const claim = await resolveCompletionClaim(props.item.claim, props.currentUserId, completed, t);
    if (claim) await tick(completed, claim);
    else setTicked(null);
  };
  const refreshList = (): void => void invalidateSpacesData().catch(() => props.retryToast(t.listRefreshFailed, refreshList));
  const isCompleted = () => ticked() ?? props.leaving.completed(props.item.id) ?? !!props.item.completedAt;
  /** A change of the task or its Undo runs: a held row that offers no Undo has one under way. */
  const busy = () =>
    ticked() !== null || completeMutation.loading() || (props.leaving.held().has(props.item.id) && !props.leaving.undo(props.item.id));

  const itemUrl = () => `${props.baseUrl}${props.baseUrl.includes("?") ? "&" : "?"}item=${props.item.id}`;
  // A row that leaves while it holds the focus hands it to the row that takes its place, else the one before it, so
  // the reader can go on ticking tasks off with the keyboard.
  onMount(() =>
    onCleanup(() => {
      const list = props.list();
      const rows = () => [...(list?.querySelectorAll<HTMLElement>(".sl-it") ?? [])];
      const row = [...(list?.querySelectorAll("a[href]") ?? [])]
        .find((link) => link.getAttribute("href") === itemUrl())
        ?.closest<HTMLElement>(".sl-it");
      const focused = document.activeElement;
      if (!list || !row || !focused || !row.contains(focused)) return;
      const position = rows().indexOf(row);
      // the tick hands focus to the next row's tick, the link to its link
      const control = focused.matches('input[type="checkbox"]') ? 'input[type="checkbox"]' : "a.sl-t";
      queueMicrotask(() => {
        if (!list.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
        const remaining = rows();
        remaining[Math.min(position, remaining.length - 1)]?.querySelector<HTMLElement>(control)?.focus();
      });
    }),
  );

  const isEvent = () => !!(props.item.startsAt && props.item.endsAt);
  const status = () => props.columns.find((column) => column.id === props.item.columnId) ?? null;
  const priorityLabel = () =>
    props.item.priority ? { urgent: t.urgent, high: t.high, medium: t.medium, low: t.low }[props.item.priority] : null;
  /** The day the item belongs to, in the reader's zone; null without one. */
  const dayKey = () =>
    props.item.startsAt
      ? dates.formatDateKey(props.item.startsAt, props.dateConfig)
      : props.item.deadline
        ? deadlineDayKey(props.item.deadline, props.dateConfig)
        : null;
  const todayKey = () => dates.formatDateKey(new Date(), props.dateConfig);
  const isLate = createMemo(() => !isCompleted() && isTaskOverdue(props.item, props.dateConfig));
  /** An event that has ended reads quiet, as the frame's past row. */
  const isPast = () => isEvent() && Date.parse(props.item.endsAt!) <= Date.now();
  /** How many days a late task is late, for the phone's note ("4 days late") where the wide row says its day. */
  const daysLate = () => {
    const key = dayKey();
    if (!key) return 0;
    const number = (value: string) => Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10)));
    return Math.round((number(todayKey()) - number(key)) / 86_400_000);
  };
  /** A day far away in another year, which the narrow column names by month and year only. */
  const isFar = (key: string) =>
    key.slice(0, 4) !== todayKey().slice(0, 4) && Math.abs(Date.parse(key) - Date.parse(todayKey())) > 180 * 86_400_000;
  const farDay = () => {
    const key = dayKey();
    if (!key || inDayGroup() || !isFar(key)) return undefined;
    return new Intl.DateTimeFormat(props.dateConfig?.locale ?? "en", { dateStyle: "medium", timeZone: "UTC" }).format(Date.parse(key));
  };
  /** "Thu 26" for a day within two weeks, else "14 Dec", or "Jan 2028" far away in another year, as the mockup's column. */
  const shortDay = (key: string) => {
    const [year = 1970, month = 1, day = 1] = key.split("-").map(Number);
    const noon = new Date(Date.UTC(year, month - 1, day, 12));
    const [ty = 1970, tm = 1, td = 1] = todayKey().split("-").map(Number);
    const distance = Math.abs(Date.UTC(year, month - 1, day) - Date.UTC(ty, tm - 1, td)) / 86_400_000;
    const format = (options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat(props.dateConfig?.locale ?? "en", { ...options, timeZone: "UTC" }).format(noon);
    if (distance <= 14) return `${format({ weekday: "short" })} ${format({ day: "numeric" })}`;
    // "14 Dec" as the mockup and My work write a later day (day before month also in English)
    const locale = props.dateConfig?.locale ?? "en";
    return new Intl.DateTimeFormat(locale.startsWith("en") ? "en-GB" : locale, {
      month: "short",
      timeZone: "UTC",
      // the column has room for two of the three; a day of the next months names its year by itself
      ...(isFar(key) ? { year: "numeric" as const } : { day: "numeric" as const }),
    }).format(noon);
  };
  /** An event that began on an earlier day and still runs today. */
  const continues = () => isEvent() && scheduleDay(props.item, todayKey(), props.dateConfig) !== dayKey();
  /** "Past events" holds events of several days, so its rows name theirs. */
  const isPastEvent = () => isEvent() && !continues() && !props.item.completedAt && dayKey()! < todayKey();
  /** In a day's group (today, tomorrow, a weekday) the group names the day: the row says its time, a date-only task none. */
  const inDayGroup = () => props.agenda && !isLate() && !isPastEvent();
  /** An event's end as the row of a running event says it: its time today, else it fills the whole day. */
  const until = () =>
    dates.formatDateKey(props.item.endsAt!, props.dateConfig) > todayKey()
      ? t.allDay
      : t.untilTime({ time: dates.formatTime(props.item.endsAt!, props.dateConfig) });
  const when = createMemo(() => {
    const key = dayKey();
    if (!key) return "–";
    if (!inDayGroup()) return shortDay(key);
    if (isEvent()) return props.item.allDay ? t.allDay : continues() ? until() : dates.formatTime(props.item.startsAt!, props.dateConfig);
    const deadline = props.item.deadline!;
    return isDateOnlyDeadline(deadline) || props.item.deadlineAllDay ? "" : dates.formatTime(deadline, props.dateConfig);
  });
  /** The quiet note after the title: an event's end and place, then the status and what else the item says. */
  const details = createMemo(() => {
    const tags = props.item.tags ?? [];
    return [
      isEvent() && !props.item.allDay && inDayGroup()
        ? continues()
          ? undefined
          : t.untilTime({ time: dates.formatTime(props.item.endsAt!, props.dateConfig) })
        : isEvent() && !props.item.allDay
          ? `${dates.formatTime(props.item.startsAt!, props.dateConfig)}–${dates.formatTime(props.item.endsAt!, props.dateConfig)}`
          : undefined,
      props.item.location ?? undefined,
      status()?.name,
      // Grouped by day, the "Overdue" group already says it.
      !props.agenda && isLate() ? t.overdue : undefined,
      props.item.estimatedDurationMinutes !== null ? formatEstimate(props.item.estimatedDurationMinutes) : undefined,
      props.item.activeBlockerCount > 0 ? t.blockedByCount({ count: props.item.activeBlockerCount }) : undefined,
      isInactiveTask(props.item) ? t.inactiveFor({ days: INACTIVE_ITEM_DAYS }) : undefined,
      tags.length
        ? `${tags
            .slice(0, 2)
            .map((tag) => tag.name)
            .join(", ")}${tags.length > 2 ? ` +${tags.length - 2}` : ""}`
        : undefined,
    ]
      .filter(Boolean)
      .join(" · ");
  });
  const blocked = () => !isCompleted() && props.item.activeBlockerCount > 0;
  /** Who has it, as faces: whoever works on it first, then the others assigned; the label names all, the first as on it. */
  const people = () =>
    itemFaces(props.item).map((face) => ({
      name: face.name,
      image: face.userId && face.avatarHash ? cloudAvatarSource(face.userId, face.avatarHash) : undefined,
    }));
  const urgent = () => (props.item.priority === "urgent" || props.item.priority === "high" ? props.item.priority : undefined);
  const titleId = createUniqueId();
  /** "I'm on it": the reader claims the task, as the open item's button does. */
  const claim = async () => {
    try {
      await claimTask({ spaceId: props.spaceId, itemId: props.item.id }, t);
      await invalidateSpacesData();
    } catch (error) {
      props.retryToast(error instanceof Error ? error.message : t.claimFailed, () => void claim());
    }
  };
  const canTick = () => !isEvent() && props.canWrite && !blocked();
  /** The day in the row's Due panel once it was changed, before it is saved; "" when it was emptied. */
  const [dueDay, setDueDay] = createSignal<string>();
  const panelDay = () => dueDay() ?? dayKey() ?? "";
  const typed = createTypedFields();
  /** Saves the task's due day (none with null); a task due at a time of day keeps that time on the new day. */
  const saveDue = async (day: string | null) => {
    const deadline = props.item.deadline;
    const time =
      deadline && !isDateOnlyDeadline(deadline) && !props.item.deadlineAllDay ? dates.formatTime(deadline, props.dateConfig) : null;
    const next =
      day === null
        ? null
        : time
          ? dates.zonedDateTimeToInstant(`${day}T${time}`, props.dateConfig?.timeZone ?? "UTC", { disambiguation: "earlier" })
          : day;
    try {
      const response = await apiClient[":id"].items[":itemId"].$patch({
        param: { id: props.spaceId, itemId: props.item.id },
        json: { deadline: next },
      });
      if (!response.ok) throw new Error(t.updateItemFailed);
      setDueDay(undefined);
      await invalidateSpacesData();
    } catch (error) {
      props.retryToast(error instanceof Error ? error.message : t.updateItemFailed, () => void saveDue(day));
    }
  };
  return (
    <li class="sl-it" data-port="" classList={{ "sl-done": isCompleted(), "sl-sel": props.isSelected, "sl-past": isPast() }}>
      <span class="sl-when" classList={{ "sl-bad": isLate() }} title={farDay()}>
        {when()}
      </span>
      <Show
        when={!isEvent()}
        fallback={
          <span class="sl-evm">
            <i class="ti ti-calendar-event" aria-hidden="true" />
          </span>
        }
      >
        {/* The tick ticks the task off or reopens it, named by its title; a reader or a blocked task sees it, closed. */}
        <label
          class="sl-tick"
          data-checked={isCompleted() ? "" : undefined}
          data-disabled={!props.canWrite || blocked() ? "" : undefined}
          data-busy={busy() ? "" : undefined}
        >
          <input
            type="checkbox"
            checked={isCompleted()}
            disabled={!props.canWrite || blocked()}
            aria-labelledby={titleId}
            aria-busy={busy() ? "true" : undefined}
            onChange={(event) => {
              const box = event.currentTarget;
              // while a change is on its way a second one waits
              if (!busy()) void toggleCompleted(box.checked);
              // the row shows what the list holds: a change it did not take (yet) springs back
              box.checked = isCompleted();
            }}
          />
          <i class="ti ti-check sl-check" aria-hidden="true" />
        </label>
      </Show>
      <div class="sl-tm">
        <Link
          class="sl-t"
          id={titleId}
          href={itemUrl()}
          aria-current={props.isSelected ? "true" : undefined}
          onNavigate={({ href }) => requestSpacesRouteNavigation(href, { scroll: "preserve" })}
        >
          {props.item.title}
        </Link>
        <span class="sl-meta">
          <Show when={when()}>
            <span class="sl-show-p">{`${isLate() ? t.daysLate({ count: daysLate() }) : (farDay() ?? when())}${details() ? " · " : ""}`}</span>
          </Show>
          {details()}
        </span>
      </div>
      <span class="sl-people">
        {/* nobody on it reads "Nobody", quiet, where the people stand (mockup v6) */}
        <Show when={people().length > 0} fallback={<span class="sl-nob">{t.nobodyAssigned}</span>}>
          <Avatar.Stack people={people()} label={itemPeople(props.item, t.onIt).join(", ")} />
        </Show>
      </span>
      <span class="sl-urg">
        <Show when={urgent()}>
          {(priority) => (
            <span class="sl-state" classList={{ "sl-bad": priority() === "urgent", "sl-warn": priority() === "high" }}>
              <span class="sl-dot" />
              {priorityLabel()}
            </span>
          )}
        </Show>
      </span>
      {/* the row's deeds show on hover and focus in the place of the people and the urgency (the mockup's hover row) */}
      <span class="sl-acts">
        {/* "Due": the day the task is due, picked in a panel; a timed task keeps its time of day */}
        <Show when={canTick() && !isCompleted()}>
          <Popover
            icon="calendar"
            title={t.due}
            content={
              <typed.Fields>
                <Field label={t.date} name={`due-${props.item.id}`}>
                  <DateInput value={panelDay()} onInput={setDueDay} />
                </Field>
              </typed.Fields>
            }
            foot={
              <>
                <Button onClick={() => void saveDue(null)}>{t.clear}</Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    if (typed.check()) void saveDue(panelDay() || null);
                  }}
                >
                  {t.save}
                </Button>
              </>
            }
          >
            {t.due}
          </Popover>
        </Show>
        <Show when={canTick() && !isCompleted() && !props.item.claim}>
          <Button icon="player-play" onClick={() => void claim()}>
            {t.imOnIt}
          </Button>
        </Show>
        <Menu
          label={t.rowActions({ title: props.item.title })}
          items={[
            {
              label: t.openItem,
              icon: "arrow-up-right",
              href: itemUrl(),
              onNavigate: () => requestSpacesRouteNavigation(itemUrl(), { scroll: "preserve" }),
            },
            ...(canTick()
              ? [
                  {
                    label: isCompleted() ? t.markIncomplete : t.markComplete,
                    icon: isCompleted() ? "arrow-back-up" : "check",
                    onClick: () => void toggleCompleted(!isCompleted()),
                  },
                ]
              : []),
          ]}
        />
      </span>
    </li>
  );
}
