import { CloudAvatar } from "@k2b/cloud/account/ui";
import type { DateContext } from "@k2b/stdlib";
import { ButtonLink, Checkbox, IconButton, Illustration, MarkdownView, Placeholder, Skeleton, toast, useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, For, type JSX, on, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { SpaceItemAssignee } from "@/contracts";
import { buildSpaceItemHref } from "@/routes";
import { overviewMessages } from "../frontend/overview-messages";
import { saveCompletion } from "./completion";
import { createRetryToasts } from "./feedback";
import type { WorkItem } from "./MyTasks";
import { myTasksMessages } from "./messages";
import { workSchedule } from "./schedule";
import TaskComment from "./TaskComment";
import { type TaskPreview, TaskProps, TitleEditor } from "./TaskFields";
import type { PwaTask } from "./task";

/** The row a task was opened from: its title, Space and date, and from a Space its status and people. */
export type OpeningItem = WorkItem & { preview?: TaskPreview; nextShortId?: string; previousShortId?: string };

/** What the detail knows: the row it was opened from, then the whole task, or why it has none. */
export type TaskDetailState =
  | { kind: "loading"; item?: OpeningItem }
  | { kind: "ready"; task: PwaTask; item?: OpeningItem }
  | { kind: "failed"; item?: OpeningItem }
  | { kind: "gone" };

type Props = {
  state: TaskDetailState;
  userId: string;
  dateConfig: DateContext;
  listHref: string;
  onRetry: () => void;
  onCompletedChange: (shortId: string, done: boolean) => void;
  /** Re-read after a write; owns recovery feedback and resolves after a covering canonical snapshot. */
  onRefresh?: () => Promise<void>;
  /** The person, for "Assign to me". */
  me?: SpaceItemAssignee;
  /** Offline, every change is off and the task says why. */
  online?: boolean;
  /** Raised to open the title field, such as from "Change title" in the head's menu. */
  editTitle?: number;
  /** A property changed here that lists show, so they read again. */
  onChanged?: () => void;
};

type EntryState = { saving: boolean; failed: boolean };

/**
 * One task in the mobile app: done or open, when, where, who, the description and the checklist. Opened from a row,
 * it shows the row's title, Space and date at once and holds the rest's place until the task arrives. Each change
 * shows at once, keeps a spinner at its fixed place while it saves, and springs back with Retry at its row when it
 * fails. A reader without write access sees why the controls are off.
 */
export default function TaskDetail(props: Props) {
  const locale = useLocale();
  const t = () => myTasksMessages.resolve([locale()]).t;
  const o = () => overviewMessages.resolve([locale()]).t;
  const retryToast = createRetryToasts();

  const summary = createMemo(() => {
    const state = props.state;
    if (state.kind === "ready") return state.task;
    if (state.kind === "gone" || !state.item) return null;
    return { ...state.item, event: Boolean(state.item.startsAt), completed: false } as const;
  });
  const task = () => (props.state.kind === "ready" ? props.state.task : null);

  // Changes made on this page, until the task is read again.
  const [done, setDone] = createSignal<boolean>();
  const [doneSaving, setDoneSaving] = createSignal(false);
  const [entries, setEntries] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const [entryStates, setEntryStates] = createSignal<ReadonlyMap<string, EntryState>>(new Map());
  const isDone = () => done() ?? summary()?.completed ?? false;
  const checklist = createMemo(() => new Map(task()?.checklist.map((entry) => [entry.id, entry])));
  const checked = (entry: PwaTask["checklist"][number]) => entries().get(entry.id) ?? entry.completed;
  const writable = () => task()?.canWrite ?? true;
  // The server renders the controls before this island runs; until then a tap would do nothing.
  const [mounted, setMounted] = createSignal(false);
  onMount(() => setMounted(true));
  const ready = () => props.state.kind === "ready" && mounted() && props.online !== false;
  const editable = () => ready() && writable();
  const [editingTitle, setEditingTitle] = createSignal(false);
  createEffect(
    on(
      () => props.editTitle,
      () => editable() && setEditingTitle(true),
      { defer: true },
    ),
  );
  const opening = () => (props.state.kind === "gone" ? undefined : props.state.item);
  const refresh = async () => {
    try {
      await props.onRefresh?.();
      return true;
    } catch {
      // The canonical reader exposes its error with Retry; keep the saved overlay until it catches up.
      return false;
    }
  };
  // A new canonical snapshot retires settled overlays; writes still in flight keep their visible choice.
  createEffect(
    on(
      task,
      () => {
        if (!doneSaving()) setDone(undefined);
        setEntries((current) => new Map([...current].filter(([id]) => entryStates().get(id)?.saving)));
        setEntryStates((current) => new Map([...current].filter(([, state]) => state.saving)));
      },
      { defer: true },
    ),
  );

  const toggleDone = async () => {
    const current = task();
    if (!current || doneSaving()) return;
    const next = !isDone();
    setDone(next);
    setDoneSaving(true);
    const outcome = await saveCompletion({ item: current, completed: next, userId: props.userId, locale: locale() });
    if (outcome === "saved") {
      props.onCompletedChange(current.shortId, next);
      const refreshed = await refresh();
      setDoneSaving(false);
      if (refreshed && props.onRefresh) setDone(undefined);
      return;
    }
    setDoneSaving(false);
    setDone(!next);
    if (outcome === "failed")
      retryToast(
        next ? t().completeFailed({ title: current.title }) : t().reopenFailed({ title: current.title }),
        o().retry,
        () => void toggleDone(),
      );
  };

  const patchState = (id: string, next: EntryState | undefined) =>
    setEntryStates((current) => {
      const map = new Map(current);
      if (next) map.set(id, next);
      else map.delete(id);
      return map;
    });

  const toggleEntry = async (entry: PwaTask["checklist"][number], value: boolean) => {
    const current = task();
    if (!current || entryStates().get(entry.id)?.saving) return;
    setEntries((map) => new Map(map).set(entry.id, value));
    patchState(entry.id, { saving: true, failed: false });
    const response = await apiClient[":id"].items[":itemId"].checklist[":entryId"]
      .$patch({ param: { id: current.spaceShortId, itemId: current.shortId, entryId: entry.id }, json: { completed: value } })
      .catch(() => null);
    if (response?.ok) {
      const refreshed = await refresh();
      patchState(entry.id, undefined);
      if (refreshed && props.onRefresh)
        setEntries((map) => {
          const next = new Map(map);
          next.delete(entry.id);
          return next;
        });
      return;
    }
    // The server kept the old state: the box springs back.
    setEntries((map) => new Map(map).set(entry.id, !value));
    if (response && (response.status === 403 || response.status === 404)) {
      patchState(entry.id, undefined);
      toast.error(response.status === 403 ? t().notAllowed({ space: current.spaceName }) : t().gone({ title: current.title }));
      return;
    }
    patchState(entry.id, { saving: false, failed: true });
  };

  const unsaved = () => [...entryStates().values()].filter((state) => state.failed).length;
  const savingEntries = () => [...entryStates().values()].some((state) => state.saving);
  const schedule = () => {
    const current = summary();
    return current ? workSchedule(current, props.dateConfig, t().allDay) : null;
  };

  const section = (title: string, aside: (() => JSX.Element) | undefined, body: JSX.Element, asideTone?: () => "danger" | undefined) => (
    <section class="spaces-pwa-task__section">
      <h4>
        {title}
        <Show when={aside}>
          <span class="spaces-pwa-task__aside" data-tone={asideTone?.()} aria-live="polite">
            {aside?.()}
          </span>
        </Show>
      </h4>
      {body}
    </section>
  );

  return (
    <Show
      when={summary()}
      fallback={
        props.state.kind === "loading" ? (
          <div class="spaces-pwa-task spaces-pwa-task__loading" aria-busy="true">
            <Skeleton class="spaces-pwa-task__sk spaces-pwa-task__sk--title" />
            <Skeleton class="spaces-pwa-task__sk spaces-pwa-task__sk--wide" />
            <Skeleton class="spaces-pwa-task__sk spaces-pwa-task__sk--short" />
          </div>
        ) : (
          <div class="spaces-pwa-task__state">
            {props.state.kind === "failed" ? (
              <Placeholder
                variant="panel"
                state="error"
                illustration={<Illustration name="error" />}
                description={t().taskLoadFailed}
                inlineAction={{ label: t().retry, onClick: () => props.onRetry() }}
              />
            ) : (
              <Placeholder
                variant="panel"
                illustration={<Illustration name="missing" />}
                description={t().taskGone}
                inlineAction={{ label: t().toList, href: props.listHref }}
              />
            )}
          </div>
        )
      }
    >
      {(current) => (
        <div class="spaces-pwa-task">
          <div class="spaces-pwa-task__title" data-done={isDone() || undefined}>
            <Show
              when={!current().event}
              fallback={
                <span class="spaces-pwa__event" aria-hidden="true">
                  <i class="ti ti-calendar-event" />
                </span>
              }
            >
              <IconButton
                class="spaces-pwa__check"
                label={isDone() ? t().reopen : t().markDone}
                tooltip={false}
                aria-pressed={isDone()}
                disabled={!ready() || !writable()}
                onClick={() => void toggleDone()}
              >
                <i class={isDone() ? "ti ti-circle-check" : "ti ti-circle"} aria-hidden="true" />
              </IconButton>
            </Show>
            <Show
              when={editingTitle() && task()}
              fallback={
                <h3>
                  <Show when={editable()} fallback={current().title}>
                    <button
                      type="button"
                      class="spaces-pwa-task__title-button"
                      aria-label={`${t().editTitle}: ${current().title}`}
                      onClick={() => setEditingTitle(true)}
                    >
                      {current().title}
                    </button>
                  </Show>
                </h3>
              }
            >
              {(loaded) => (
                <TitleEditor
                  task={loaded()}
                  onDone={() => setEditingTitle(false)}
                  onRefresh={() => props.onRefresh?.() ?? Promise.resolve()}
                  onChanged={() => props.onChanged?.()}
                />
              )}
            </Show>
          </div>
          <Show when={!writable()}>
            <p class="spaces-pwa-task__note" role="status">
              <i class="ti ti-lock" aria-hidden="true" />
              {t().readOnly({ space: current().spaceName })}
            </p>
          </Show>
          <Show when={writable() && props.online === false}>
            <p class="spaces-pwa-task__note" role="status">
              <i class="ti ti-wifi-off" aria-hidden="true" />
              {t().offlineTask}
            </p>
          </Show>
          <Show when={!current().event}>
            <dl class="spaces-pwa-task__props spaces-pwa-task__props--edit">
              <TaskProps
                task={task() ?? undefined}
                preview={opening()?.preview ?? { deadline: current().deadline }}
                userId={props.userId}
                me={props.me}
                dateConfig={props.dateConfig}
                editable={editable()}
                nextShortId={opening()?.nextShortId}
                previousShortId={opening()?.previousShortId}
                onRefresh={() => props.onRefresh?.() ?? Promise.resolve()}
                onChanged={() => props.onChanged?.()}
              />
            </dl>
          </Show>
          <Show when={current().event}>
            <dl class="spaces-pwa-task__props">
              <dt>{current().event ? t().when : t().due}</dt>
              <dd data-overdue={schedule()?.overdue || undefined}>
                <i class={schedule()?.icon ?? "ti ti-calendar-due"} aria-hidden="true" />
                <Show when={schedule()} fallback={t().noDate}>
                  {(info) => <time datetime={info().datetime}>{info().text}</time>}
                </Show>
              </dd>
              <Show when={task()?.location}>
                {(place) => (
                  <>
                    <dt>{t().place}</dt>
                    <dd>
                      <i class="ti ti-map-pin" aria-hidden="true" />
                      {place()}
                    </dd>
                  </>
                )}
              </Show>
              <Show when={task()?.people.length}>
                <dt>{current().event ? t().attending : t().assigned}</dt>
                <dd>
                  <span class="spaces-pwa-task__avatars">
                    <For each={task()?.people}>
                      {(person) => (
                        <CloudAvatar
                          username={person.displayName}
                          userId={person.id}
                          avatarHash={person.avatarHash}
                          kind={person.kind}
                          size="xs"
                        />
                      )}
                    </For>
                  </span>
                  {task()
                    ?.people.map((person) => person.displayName)
                    .join(", ")}
                </dd>
              </Show>
            </dl>
          </Show>
          <Show
            when={task()}
            fallback={
              <Show
                when={props.state.kind === "failed"}
                fallback={
                  <div class="spaces-pwa-task__loading" aria-busy="true">
                    {section(t().description, undefined, <Skeleton class="spaces-pwa-task__sk spaces-pwa-task__sk--wide" />)}
                    {section(
                      t().checklist,
                      undefined,
                      <>
                        <Skeleton class="spaces-pwa-task__sk" />
                        <Skeleton class="spaces-pwa-task__sk spaces-pwa-task__sk--short" />
                        <Skeleton class="spaces-pwa-task__sk" />
                      </>,
                    )}
                  </div>
                }
              >
                <Placeholder
                  state="error"
                  illustration={<Illustration name="error" />}
                  description={t().taskLoadFailed}
                  inlineAction={{ label: t().retry, onClick: () => props.onRetry() }}
                />
              </Show>
            }
          >
            {(loaded) => (
              <>
                <Show when={!loaded().description && !loaded().checklist.length}>
                  {/* The title, the properties and the comments stay in sight: one line, no motif. */}
                  <Placeholder variant="inline" description={loaded().event ? t().noDescription : t().nothingMore} />
                </Show>
                <Show when={loaded().description}>
                  {(markdown) => section(t().description, undefined, <MarkdownView markdown={markdown()} headingScale="compact" />)}
                </Show>
                <Show when={loaded().checklist.length}>
                  {section(
                    t().checklist,
                    () =>
                      unsaved() ? (
                        t().unsaved({ count: unsaved() })
                      ) : savingEntries() ? (
                        <>
                          <i class="ti ti-loader-2 k2b-spin" aria-hidden="true" />
                          {t().saving}
                        </>
                      ) : (
                        t().checked({ done: loaded().checklist.filter(checked).length, total: loaded().checklist.length })
                      ),
                    <ul class="spaces-pwa-task__checklist">
                      <For each={[...checklist().keys()]}>
                        {(id) => {
                          const entry = () => checklist().get(id)!;
                          const state = () => entryStates().get(id);
                          return (
                            <li data-done={checked(entry()) || undefined}>
                              <Checkbox
                                label={entry().label}
                                value={() => checked(entry())}
                                disabled={!loaded().canWrite || !mounted() || props.online === false || state()?.saving}
                                onValueChange={(value) => void toggleEntry(entry(), value)}
                              />
                              <span class="spaces-pwa-task__slot">
                                <Show when={state()?.saving}>
                                  <i class="ti ti-loader-2 k2b-spin" role="img" aria-label={t().saving} />
                                </Show>
                                <Show when={state()?.failed}>
                                  <IconButton
                                    class="spaces-pwa-task__retry"
                                    label={t().retryItem({ label: entry().label })}
                                    tooltip={false}
                                    onClick={() => void toggleEntry(entry(), !checked(entry()))}
                                  >
                                    <i class="ti ti-refresh" aria-hidden="true" />
                                  </IconButton>
                                </Show>
                              </span>
                            </li>
                          );
                        }}
                      </For>
                    </ul>,
                    () => (unsaved() ? "danger" : undefined),
                  )}
                </Show>
                {/* A reader who may change the task may comment on it; one field per task, so a draft never moves. */}
                <Show when={loaded().canWrite}>
                  <Show when={`${loaded().spaceShortId}/${loaded().shortId}`} keyed>
                    {section(t().comment, undefined, <TaskComment task={loaded()} userId={props.userId} />)}
                  </Show>
                </Show>
                <div class="spaces-pwa-task__foot">
                  <ButtonLink variant="secondary" href={buildSpaceItemHref(loaded().spaceShortId, loaded().shortId)}>
                    <i class="ti ti-external-link" aria-hidden="true" />
                    {t().openInSpaces}
                  </ButtonLink>
                </div>
              </>
            )}
          </Show>
        </div>
      )}
    </Show>
  );
}
