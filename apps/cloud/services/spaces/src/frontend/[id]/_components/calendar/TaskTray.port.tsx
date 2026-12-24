import { Link } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { Check, Empty, useLocale, useToast } from "@k2b/ui/v2";
import { createComputed, createSignal, createUniqueId, For, type JSX, onCleanup, Show, untrack } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { SpaceItem } from "@/contracts";
import { formatDeadline } from "@/presentation/deadline";
import { useSpaceMessages } from "../../messages";
import { type ClaimFields, resolveCompletionClaim } from "../shared/claim/claim";
import { setItemCompleted, showCompletion } from "../shared/completion";
import { createLeavingItems, keepHeld, snapshotOf } from "../shared/leaving";
import { invalidateSpacesData, requestSpacesDetailNavigation } from "../workspace/workspace-events";
import type { CalendarTray as Tray } from "../workspace/workspace-types";
import { type TaskTraySection, taskTrayPlanBlock } from "./tray";

type Props = {
  spaceId: string;
  /** The tasks to show, or null while the day that brings them loads; the row keeps its place meanwhile. */
  tray: Tray | null;
  /** Whether the calendar's filter narrows the tray; an empty tray then says so. */
  filtered: boolean;
  /** Whether the reader may check tasks off. */
  canCheck: boolean;
  /** The reader, whose own claim on a task goes with checking it off. */
  currentUserId?: string;
  itemHref: (item: SpaceItem) => string;
  /** The list view with every task of a part, or undefined where the filter rules the part out. */
  listHref: (section: TaskTraySection) => string | undefined;
  dateConfig?: DateContext;
  /** Starts dragging a task into the free time of the day above, to plan it there; without it tasks only open. */
  onSchedule?: (item: SpaceItem) => void;
  onSchedulePointerDown?: (event: PointerEvent, item: SpaceItem) => void;
};

const emptyTray: Tray = { overdue: { items: [], total: 0 }, undated: { items: [], total: 0 } };

/**
 * Tasks a day has no place for, in one fixed row below the day view: open tasks whose deadline passed before today,
 * and open tasks of the reader without a deadline. The row keeps its height whatever it holds, so the day never moves
 * when tasks come or go; more tasks than fit scroll sideways. It follows the day in the document as on screen, so Tab
 * and a screen reader reach it in the order the reader sees.
 */
export default function TaskTray(props: Props) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const toast = useToast();
  /** Checkbox states the reader just set, shown until the refresh after the change is in. */
  const [checking, setChecking] = createSignal<Record<string, boolean>>({});
  const settle = (id: string) =>
    setChecking((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  const refreshFailed = () => toast(t.calendarRefreshFailed, { status: "bad", retry: refresh });
  const refresh = (): Promise<void> =>
    invalidateSpacesData().catch(() => {
      refreshFailed();
    });
  /**
   * Tasks checked off here stay in the row, done, for a moment after the refresh drops them, then shrink away. While a
   * task leaves, unticking it runs the Undo its confirmation offers.
   */
  const leaving = createLeavingItems<SpaceItem>();
  /** Whether the tray as loaded has the task; a task leaves it once it is completed. */
  const inTray = (id: string) =>
    [...(props.tray?.overdue.items ?? []), ...(props.tray?.undated.items ?? [])].some((item) => item.id === id);
  /** Whether the task's change or its Undo runs: a held task without an Undo still has one under way. */
  const busy = (id: string) => id in checking() || (leaving.held().has(id) && !leaving.undo(id));
  /** Whether the box shows the task done: the reader's latest choice, else what the tray holds or has. */
  const shownDone = (item: SpaceItem) => checking()[item.id] ?? leaving.completed(item.id) ?? Boolean(item.completedAt);
  /** A task the reader claimed completes with that claim; one claimed by someone else asks once to take it over. */
  const toggle = async (item: SpaceItem, completed: boolean) => {
    if (busy(item.id)) return;
    // Unticking a task that is still leaving is its Undo.
    const undo = leaving.undo(item.id);
    if (undo) return undo();
    // The box shows the tick at once; declining to take a claim over clears it again.
    setChecking((current) => ({ ...current, [item.id]: completed }));
    const previous = snapshotOf(item);
    const claim: ClaimFields | null = props.currentUserId
      ? await resolveCompletionClaim(item.claim, props.currentUserId, completed, t)
      : {};
    if (!claim) return settle(item.id);
    leaving.hold(previous, completed);
    let changed: SpaceItem;
    try {
      changed = await setItemCompleted({ spaceId: props.spaceId, itemId: item.id, completed, ...claim }, t.updateFailed);
    } catch (error) {
      settle(item.id);
      leaving.release(item.id);
      // The box is the retry: an old toast must never replay a click after a later completion or claim change.
      toast(error instanceof Error ? error.message : t.updateFailed, { status: "bad" });
      return;
    }
    // A completed task leaves the tray, so the toast confirms it and offers Undo, which puts the task back in its place,
    // also while it is still leaving.
    const change = { spaceId: props.spaceId, previous, changed, currentUserId: props.currentUserId, completed };
    await showCompletion(change, { leaving, isListed: inTray, refreshFailed, toast }, t);
    settle(item.id);
  };
  // A task keeps its row while it stays in the tray, so a refresh that brings the same tasks again, such as after a
  // change elsewhere in the Space, leaves keyboard focus where it is. A task just checked off keeps its place a moment.
  const [tray, setTray] = createStore<Tray>({ overdue: { items: [], total: 0 }, undated: { items: [], total: 0 } });
  createComputed(() => {
    const next = props.tray ?? emptyTray;
    const held = leaving.held();
    untrack(() =>
      setTray(
        reconcile({
          overdue: { ...next.overdue, items: keepHeld(tray.overdue.items, next.overdue.items, held) },
          undated: { ...next.undated, items: keepHeld(tray.undated.items, next.undated.items, held) },
        }),
      ),
    );
  });
  let region: HTMLElement | undefined;

  /**
   * A row that leaves while it holds keyboard focus, such as a task just checked off, hands focus to the row that takes
   * its place, else to the row before it, else to the tray itself, so the next Tab does not start over at the top.
   */
  const handOffFocus = (row: HTMLElement) => {
    const container = region;
    const focused = document.activeElement;
    if (!container || !focused || !row.contains(focused)) return;
    const rows = () => [...container.querySelectorAll<HTMLElement>("li")];
    const position = rows().indexOf(row);
    const control = focused instanceof HTMLInputElement ? "input" : "a";
    queueMicrotask(() => {
      // The whole tray left with the row, or focus has already moved on.
      if (!container.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
      const remaining = rows();
      const next = remaining[Math.min(position, remaining.length - 1)];
      (next?.querySelector<HTMLElement>(control) ?? next?.querySelector<HTMLElement>("input, a") ?? container).focus();
    });
  };
  const Row = (row: {
    item?: string;
    collapsing?: boolean;
    /** The row lifts while its task is dragged into the day, and a long press on it is no link preview. */
    dragSource?: boolean;
    onClick?: JSX.EventHandler<HTMLLIElement, MouseEvent>;
    children: JSX.Element;
  }) => {
    let element: HTMLLIElement | undefined;
    onCleanup(() => element && handOffFocus(element));
    return (
      // biome-ignore lint/a11y/useKeyWithClickEvents: it only watches the clicks of the checkbox inside, which Space fires too.
      <li
        ref={element}
        class={row.item ? `sp-tray-leaving${row.collapsing ? " sp-tray-collapse" : ""}` : "sp-tray-more-row"}
        data-spaces-tray-item={row.item}
        data-calendar-drag-source={row.dragSource ? "" : undefined}
        onClick={row.onClick}
      >
        {row.children}
      </li>
    );
  };

  /** The due day with its date, such as "Tue, Oct 6": a weekday alone is ambiguous here. */
  const dueDay = (deadline: string) => formatDeadline(deadline, { ...props.dateConfig, locale: props.dateConfig?.locale ?? locale() });
  const empty = () => tray.overdue.items.length === 0 && tray.undated.items.length === 0;
  const dragHintId = createUniqueId();

  const Section = (section: { kind: TaskTraySection; label: string; allLabel: (count: number) => string }) => {
    const headingId = createUniqueId();
    const list = () => tray[section.kind];
    // A part whose last tasks leave shrinks with them, heading and gap included, so the part after it slides over
    // instead of jumping once the tasks have gone. The space between two parts belongs to the first.
    const collapsing = () => list().items.length > 0 && list().items.every((item) => leaving.collapsing(item.id));
    return (
      <Show when={list().items.length > 0}>
        <div class="sp-tray-section sp-tray-leaving" data-collapsing={collapsing() ? "" : undefined}>
          <div class="sp-tray-section-body" data-collapsing={collapsing() ? "" : undefined}>
            <h3 id={headingId} class="sp-tray-heading" data-overdue={section.kind === "overdue" ? "" : undefined}>
              {section.label}
            </h3>
            <ul aria-labelledby={headingId} class="sp-tray-items">
              <For each={list().items}>
                {(item) => {
                  const blocked = () => item.activeBlockerCount > 0;
                  const href = () => props.itemHref(item);
                  const collapsing = () => leaving.collapsing(item.id);
                  // Where the tray offers planning, a task the server would refuse offers no drag and says why (#1701).
                  const planBlock = () => (props.onSchedulePointerDown ? taskTrayPlanBlock(item) : null);
                  const plannable = () => Boolean(props.onSchedulePointerDown) && !planBlock();
                  return (
                    // A task that leaves shrinks to nothing, gap included, so the tasks after it slide over instead of
                    // jumping. The chip's padding sits inside a wrapper without any, so the column can reach zero.
                    <Row
                      item={item.id}
                      dragSource={plannable()}
                      collapsing={collapsing()}
                      onClick={(event) => {
                        // Until the change is in, the box ignores another click or Space, so it cannot get out of step
                        // with the change. Unlike disabling it, this keeps keyboard focus on the box.
                        if (event.target instanceof HTMLInputElement && busy(item.id)) event.preventDefault();
                      }}
                    >
                      <div class="sp-tray-item-body" data-collapsing={collapsing() ? "" : undefined}>
                        <div class="sp-tray-chip">
                          <Show when={props.canCheck && !blocked()}>
                            {/* The field shrinks like any flex item; a long title would squeeze it under its box. */}
                            <span class="sp-tray-check">
                              <Check
                                labelHidden
                                label={`${t.markComplete}: ${item.title}`}
                                checked={shownDone(item)}
                                onChange={(completed) => void toggle(item, completed)}
                              />
                            </span>
                          </Show>
                          <Show when={blocked()}>
                            <i class="ti ti-lock sp-tray-lock" aria-hidden="true" />
                          </Show>
                          {/* It paints over the checkbox's touch area, so a tap on the task opens it. */}
                          <Link
                            href={href()}
                            class="sp-tray-link"
                            draggable={plannable() ? false : undefined}
                            aria-describedby={plannable() ? dragHintId : undefined}
                            title={
                              planBlock() === "claimed"
                                ? t.taskTrayClaimedNext
                                : planBlock() === "estimated"
                                  ? t.taskTrayEstimatedNext
                                  : undefined
                            }
                            onPointerDown={(event) => {
                              // A task being checked off, or leaving the row after it, stays where it is.
                              if (!plannable() || event.button !== 0 || !event.isPrimary || busy(item.id) || leaving.held().has(item.id))
                                return;
                              props.onSchedulePointerDown?.(event, item);
                            }}
                            onNavigate={({ href }) => requestSpacesDetailNavigation(href, { scroll: "preserve" })}
                          >
                            <span class="sp-tray-title" data-done={shownDone(item) ? "" : undefined}>
                              {item.title}
                            </span>
                            <Show when={section.kind === "overdue" && item.deadline}>
                              {(deadline) => (
                                <span class="sp-tray-due">
                                  <span class="sp-tray-sr">{t.deadline}: </span>
                                  {dueDay(deadline())}
                                </span>
                              )}
                            </Show>
                            <Show when={blocked()}>
                              <span class="sp-tray-sr">, {t.blockedByCount({ count: item.activeBlockerCount })}</span>
                            </Show>
                            <Show when={plannable()}>
                              <i class="ti ti-grip-vertical sp-tray-grip" aria-hidden="true" />
                            </Show>
                            <Show when={planBlock()}>
                              {(block) => (
                                <span class="sp-tray-note">{block() === "claimed" ? t.taskTrayClaimed : t.taskTrayEstimated}</span>
                              )}
                            </Show>
                          </Link>
                          <Show when={plannable() && props.onSchedule}>
                            {/* The entry is 28 px high, lower than a v2 button. */}
                            <button
                              type="button"
                              class="sp-tray-plan"
                              aria-label={t.scheduleTask({ title: item.title })}
                              title={t.scheduleTask({ title: item.title })}
                              disabled={busy(item.id) || leaving.held().has(item.id)}
                              onClick={() => props.onSchedule?.(item)}
                            >
                              <i class="ti ti-calendar-plus" aria-hidden="true" />
                            </button>
                          </Show>
                        </div>
                      </div>
                    </Row>
                  );
                }}
              </For>
              <Show when={list().total > list().items.length}>
                <Row>
                  {/* The name starts with the visible words, so voice control finds the link by what it shows. */}
                  <a href={props.listHref(section.kind)} aria-label={section.allLabel(list().total)} class="sp-tray-more">
                    {t.taskTrayShowAll}
                  </a>
                </Row>
              </Show>
            </ul>
          </div>
        </div>
      </Show>
    );
  };

  return (
    <section
      ref={region}
      data-port
      // Where focus lands once the last task left.
      tabIndex={-1}
      aria-label={t.taskTray}
      aria-busy={props.tray ? undefined : "true"}
      class="sp-tray"
      data-spaces-task-tray
      // Moving the pointer over the tray, maybe towards the next task, keeps the tasks that left in place a while longer.
      on:pointermove={(event) => event.pointerType === "mouse" && leaving.postpone()}
    >
      <Show
        when={!empty()}
        fallback={
          <Show when={props.tray}>
            {/* The row is 44 px high with or without tasks: one line, no motif. */}
            <div class="sp-tray-free">
              <Empty quiet text={props.filtered ? t.taskTrayEmptyFiltered : t.taskTrayEmpty} />
            </div>
          </Show>
        }
      >
        {/* It contains the words only a screen reader hears, which sit absolutely, so they scroll with their task
            instead of reaching past the page. */}
        {/* k2b-ui gap: no v2 ScrollArea; this port's horizontal strip uses native overflow, as the calendar does. */}
        <div class="sp-tray-scroll">
          <div class="sp-tray-strip">
            <Section kind="overdue" label={t.overdue} allLabel={(count) => t.taskTrayAllOverdue({ count })} />
            <Section kind="undated" label={t.taskTrayUndated} allLabel={(count) => t.taskTrayAllUndated({ count })} />
            <Show when={props.onSchedulePointerDown}>
              <span id={dragHintId} class="sp-tray-hint">
                <span class="sp-tray-mouse-hint">{t.taskTrayDragHint}</span>
                <span class="sp-tray-touch-hint">{t.taskTrayDragHintTouch}</span>
              </span>
            </Show>
          </div>
        </div>
      </Show>
    </section>
  );
}
