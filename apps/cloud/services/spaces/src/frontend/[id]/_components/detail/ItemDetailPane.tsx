import { cloudAvatarImage } from "@k2b/cloud/account/ui";
import { cloudIdMessages, useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { Link } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation as mutations, optimistic } from "@k2b/stdlib/solid";
import { announce, useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Canvas,
  Chip,
  confirm,
  createTypedFields,
  DateInput,
  Dialog,
  Facts,
  Failed,
  Field,
  Icon,
  Illustration,
  Input,
  Loading,
  Menu,
  type MenuEntry,
  menuKeys,
  Pane,
  type Person,
  Picker,
  Popover,
  Prose,
  Text,
  TimeInput,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import {
  MAX_ESTIMATED_DURATION_MINUTES,
  type SpaceColumn,
  type SpaceDetail,
  type SpaceItem,
  type SpaceItemAssignee,
  type WormholeTransferResult,
} from "@/contracts";
import { daysUntilDeadline, deadlineDayKey, formatDeadline, isDateOnlyDeadline } from "@/presentation/deadline";
import { type Repetition, repetitionOf, summarizeRecurrence } from "@/presentation/recurrence";
import { spaceCommandMessages } from "../../../../commands";
import { createRetryToasts } from "../../../lib/feedback";
import { ChangedMeanwhileError, readResponseError, readSaveError } from "../../../lib/response";
import { sendPastPage } from "../../../lib/send-past-page";
import { useSpaceMessages } from "../../messages";
import { askRemovalScope } from "../calendar/RecurringScope";
import { openTemplateDialog } from "../edit/TemplateDialog";
import { templateFromItem } from "../edit/template-from-item";
import { formatEstimate } from "../list/ItemRow";
import {
  type ClaimFields,
  claimTask,
  promptReleaseNote,
  releaseTask,
  resolveAssigneeClaim,
  resolveCompletionClaim,
  resolveTransferClaim,
  takeOverTask,
} from "../shared/claim/claim";
import { setItemCompleted } from "../shared/completion";
import { type CreateOnce, createOnce } from "../shared/create-once";
import { deleteEvents } from "../shared/delete-events";
import { openEditItemDialog } from "../shared/editItem";
import { assigneeChoice } from "../shared/item-form/assignee-choice";
import { dateOnlyRange, datePart, instantFromLocalDateTime } from "../shared/item-form/date";
import { priorityChoices } from "../shared/item-form/options";
import type { ItemFormData } from "../shared/item-form/types";
import { snapshotOf } from "../shared/leaving";
import { ownChange, ownChangesRead } from "../shared/own-changes";
import ItemReactions from "../shared/reactions/ItemReactions.port";
import { createReactionToasts } from "../shared/reactions/reaction-toasts";
import { invalidateSpacesData, requestSpacesRouteNavigation } from "../workspace/workspace-events";
import type { SpaceItemDetail } from "../workspace/workspace-types";
import { canTransferThroughWormhole, showWormholeTransferToast, transferThroughWormhole } from "../wormhole-transfer";
import CommentsSection from "./CommentsSection.port";
import ItemDescription from "./ItemDescription.port";
import ItemHead from "./ItemHead.port";
import ItemHistorySection from "./ItemHistorySection.port";
import ItemLinksSection from "./ItemLinksSection.port";
import ItemTitle from "./ItemTitle.port";
import type { useItemDetailRoute } from "./item-detail-route";
import TaskAttachmentsSection from "./TaskAttachmentsSection.port";
import TaskChecklistSection from "./TaskChecklistSection.port";
import Tick from "./Tick.port";
import { useItemComments } from "./use-item-comments";

type Shared = {
  space: SpaceDetail;
  currentUserId: string;
  dateConfig?: DateContext;
  canWrite: boolean;
  mailIntegrationAvailable: boolean;
  /**
   * The server's time of the page's snapshot. Due dates read against it on the server and in the first browser picture,
   * so both agree; the browser's clock takes over once the page is live.
   */
  now?: string;
};

type Props = Shared & {
  route: ReturnType<typeof useItemDetailRoute>;
  spaceName: string;
  /** List, Table and Kanban step with J and K; the Calendar does not. */
  steppable: boolean;
};

/** "yesterday", "in 3 days", "in 2 weeks" for a number of calendar days, so the words change at midnight. */
const daysAway = (days: number, locale: string): string => {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  return Math.abs(days) < 14 ? format.format(days, "day") : format.format(Math.round(days / 7), "week");
};

/** Hands the focus to the name in the open item's identity head (a focus target of its own); false while there is none. */
const focusDetailTitle = () => {
  const title = document.querySelector<HTMLElement>('[data-k2-part="Pane"][data-detail] .it-dhead .it-h1');
  if (!title) return false;
  title.focus({ preventScroll: true });
  return true;
};

/**
 * The open item beside a Space's view: on a wide screen a column, on the phone a page with one way back. The address
 * names it; while it loads or fails, its place says so, and J and K step to the next or previous row.
 */
export default function ItemDetailPane(props: Props) {
  const t = useSpaceMessages();
  const closeButton = () => (
    <Button
      variant="ghost"
      icon="x"
      closes
      label={t.closeItemDetails}
      href={props.route.baseHref()}
      onNavigate={() => props.route.close()}
    />
  );
  // The title takes the focus when the detail had it, or nothing had it, and the shown item changes: a step with J or
  // K from inside the detail, or an open on the phone, where the row that had the focus gives way to the detail. It
  // keeps the wish while the next item loads, so a second step from the loading title still ends on the item's title.
  const [titleWanted, setTitleWanted] = createSignal(false);
  createEffect(() => {
    const loaded = props.route.detail();
    props.route.error();
    if (!titleWanted()) return;
    queueMicrotask(() => {
      if (focusDetailTitle() && loaded) setTitleWanted(false);
    });
  });
  onMount(() => {
    const opener = document.activeElement;
    if (!(opener instanceof HTMLElement) || opener === document.body || opener.closest("[data-detail]")) return;
    requestAnimationFrame(() => {
      if (document.activeElement === document.body || (document.activeElement === opener && opener.getClientRects().length === 0))
        setTitleWanted(true);
    });
  });
  createEffect(() => {
    if (!props.steppable) return;
    // J and K step through the rows of the view, as the shortcuts of the page.
    for (const [key, direction] of [
      ["j", 1],
      ["k", -1],
    ] as const)
      onCleanup(
        registerContextAwareCommand({
          scope: "selection",
          id: `spaces.detail.${key}`,
          title: direction === 1 ? t.nextItem : t.previousItem,
          description: t.stepDescription,
          icon: direction === 1 ? "ti ti-arrow-down" : "ti ti-arrow-up",
          shortcut: key,
          action: () => {
            const active = document.activeElement;
            const fromDetail = !active || active === document.body || active.closest("[data-detail]") !== null;
            if (props.route.step(direction) && fromDetail) setTitleWanted(true);
          },
        }),
      );
  });
  return (
    <Show
      when={props.route.detail()}
      fallback={
        <Pane
          detail
          width={{ min: 360, default: 480 }}
          label={props.route.error() ? t.couldNotLoadDetails : t.loadingDetails}
          back={{ label: props.spaceName, href: props.route.baseHref(), onNavigate: () => props.route.close() }}
          // the item's menu keeps its place in the phone's bar while the item loads; an item that failed has none
          backActions={props.route.error() ? undefined : <Button variant="ghost" icon="dots" label={t.moreItemActions} disabled />}
          head={<Bar end={closeButton()} />}
        >
          <Show when={props.route.error()} fallback={<Loading rows={6} lines={1} />}>
            {(error) => (
              <Failed
                illustration={<Illustration name="error" />}
                text={`${t.couldNotLoadDetails}: ${error().message}`}
                onRetry={props.route.retry}
              />
            )}
          </Show>
        </Pane>
      }
    >
      {/* Not keyed: a refreshed snapshot of the same item keeps its editors, focus and drafts. */}
      {(detail) => <ItemDetail {...props} detail={detail()} close={closeButton} />}
    </Show>
  );
}

function ItemDetail(props: Props & { detail: SpaceItemDetail; close: () => JSXElement }) {
  const locale = useLocale();
  const t = useSpaceMessages();
  const toast = useToast();
  const retryToast = createRetryToasts(toast);
  const reactionNotices = createReactionToasts();
  const item = () => props.detail.item;
  const spaceId = props.space.id;
  const baseHref = () => props.route.baseHref();
  const recurring = () => props.detail.recurringContext;
  const reconcileAfterWrite = (): void =>
    void ownChange(invalidateSpacesData()).catch(() => retryToast(t.itemRefreshFailed, reconcileAfterWrite));
  const failed = (error: Error) => toast(error.message, { status: "bad" });

  /**
   * Done and reopen show at once; the server's answer replaces the shown time, and a refusal puts the state back
   * with its reason and a retry (#4817).
   */
  const completion = optimistic.create<SpaceItem>({
    key: (shown) => shown.id,
    onError: (error, failure) => retryToast(error.message, () => void failure.retry()),
  });
  const isEvent = () => Boolean(item().startsAt && item().endsAt);
  /** A status completes or reopens the item with it, so the tick follows a chosen status before the server answers. */
  const isCompleted = () =>
    columnEdit.value() === item().columnId ? !!completion.item(item()).completedAt : isDoneStatus(columnEdit.value());
  const isGeneratedOccurrence = () => Boolean(recurring() && !recurring()!.isOverride);
  const canEditItem = createMemo(() => props.canWrite && !isGeneratedOccurrence());
  // One count everywhere: the server's, as the list row reads it; it also counts blockers this reader cannot open.
  const activeBlockerCount = () => item().activeBlockerCount;
  /** Active blockers the reader cannot see here (in Spaces they have no access to). */
  const hiddenBlockers = () =>
    Math.max(0, activeBlockerCount() - props.detail.blockedBy.filter((dependency) => !dependency.blocker.completedAt).length);
  const completionBlocked = () => !isCompleted() && activeBlockerCount() > 0;
  const scheduleStart = () => recurring()?.startsAt ?? item().startsAt;
  const scheduleEnd = () => recurring()?.endsAt ?? item().endsAt;
  const itemHref = (itemId: string) => {
    const url = new URL(baseHref(), "http://spaces.local");
    url.searchParams.set("item", itemId);
    return `${url.pathname}${url.search}`;
  };
  const seriesHref = () => (recurring() ? itemHref(recurring()!.seriesItemId) : baseHref());
  const open = (href: string) => requestSpacesRouteNavigation(href, { scroll: "preserve" });

  const patchItem = async (itemId: string, data: Record<string, unknown>) => {
    const res = await sendPastPage(data, (init) =>
      apiClient[":id"].items[":itemId"].$patch({ param: { id: spaceId, itemId }, json: data }, { init }),
    );
    if (!res.ok) throw new Error(await readResponseError(res, t.updateItemFailed));
    return (await res.json()) as SpaceItem;
  };
  /** Reads a text again that someone else changed. The notice at it says so at once, and names the new text once it is here. */
  const readChanged = (error: Error) => {
    // When this read fails, the notice goes on saying that the new text is missing, and its Retry reads again.
    if (error instanceof ChangedMeanwhileError) void invalidateSpacesData().catch(() => undefined);
    return error;
  };
  /** Never overwrites a name someone else gave meanwhile. */
  const saveTitle = async (itemId: string, title: string, expectedTitle: string) => {
    const json = { title, expectedTitle };
    const res = await sendPastPage(json, (init) =>
      apiClient[":id"].items[":itemId"].$patch({ param: { id: spaceId, itemId }, json }, { init }),
    );
    if (res.ok) return reconcileAfterWrite();
    throw readChanged(await readSaveError(res, { changed: { TITLE_CONFLICT: t.titleChanged }, failed: t.updateItemFailed }));
  };
  const updateMutation = mutations.create<SpaceItem, Record<string, unknown>>({
    mutation: (data) => patchItem(item().id, data),
    onSuccess: () => reconcileAfterWrite(),
    onError: failed,
  });

  /**
   * One property edited in place: the value shows at once and falls back when the write fails. Edits made while a
   * save runs are not lost: the last one is saved next, so ticking two tags in a row keeps both. All of them go to the
   * item the first one was made on, also when another item is open by then.
   */
  const createPropertyEdit = <T,>(current: () => T, patch: (value: T, previous: T) => Record<string, unknown>) => {
    const [value, setValue] = createSignal<T>(current());
    type Edit = { itemId: string; next: T; previous: T; data: Record<string, unknown> };
    let saving: Edit | undefined;
    const waiting = new Map<string, Edit>();
    createEffect(() => {
      const row = item().id;
      const next = current();
      const pending = waiting.get(row) ?? (saving?.itemId === row ? saving : undefined);
      setValue(() => (pending ? pending.next : next));
    });
    const mutation = mutations.create<SpaceItem, Edit>({
      mutation: (edit) => patchItem(edit.itemId, edit.data),
      onError: failed,
    });
    const update = async (next: T) => {
      const itemId = item().id;
      const previous = saving?.itemId === itemId ? saving.next : (waiting.get(itemId)?.previous ?? value());
      setValue(() => next);
      if (JSON.stringify(next) === JSON.stringify(previous)) {
        waiting.delete(itemId);
        return;
      }
      waiting.set(itemId, { itemId, next, previous, data: patch(next, previous) });
      if (saving) return;
      // Coalesce edits only within the same item. A refresh during a write keeps the pending value.
      for (const edit of waiting.values()) {
        waiting.delete(edit.itemId);
        saving = edit;
        try {
          const outcome = await mutation.mutate(edit);
          if (outcome !== "success") {
            waiting.delete(edit.itemId);
            if (item().id === edit.itemId) setValue(() => edit.previous);
          } else if (!waiting.has(edit.itemId)) reconcileAfterWrite();
        } finally {
          saving = undefined;
        }
      }
    };
    return { value, update, loading: mutation.loading };
  };
  const deadlineEdit = createPropertyEdit(
    () => item().deadline,
    (deadline) => ({ deadline }),
  );
  const estimateEdit = createPropertyEdit(
    () => item().estimatedDurationMinutes,
    (estimatedDurationMinutes) => ({ estimatedDurationMinutes }),
  );
  const priorityEdit = createPropertyEdit<string | null>(
    () => item().priority,
    (priority) => ({ priority }),
  );
  const tagsEdit = createPropertyEdit(
    () => item().tags?.map((tag) => tag.id) ?? [],
    (tagIds) => ({ tagIds }),
  );
  const isDoneStatus = (columnId: string) => props.space.columns.find((entry) => entry.id === columnId)?.isDone ?? false;
  /** The claim the last chosen status ends or takes over, as the server asks for it. */
  let statusClaim: ClaimFields = {};
  const columnEdit = createPropertyEdit(
    () => item().columnId,
    (columnId) => ({ columnId, ...statusClaim }),
  );
  /** A status that completes or reopens the item asks about someone else's claim, as the tick does. */
  const chooseStatus = async (columnId: string) => {
    const itemId = item().id;
    const completed = isDoneStatus(columnId);
    const claim = completed === isCompleted() ? {} : await resolveCompletionClaim(item().claim, props.currentUserId, completed, t);
    if (!claim || item().id !== itemId) return;
    statusClaim = claim;
    await columnEdit.update(columnId);
  };

  /** A later press can join the same save after removal of the holder was confirmed. */
  let endedClaim: ClaimFields = {};
  const assigneesEdit = createPropertyEdit<SpaceItemAssignee[]>(
    () => item().assignees ?? [],
    (next, previous) => ({
      addAssigneeIds: next.filter((person) => !previous.some((known) => known.id === person.id)).map((person) => person.id),
      removeAssigneeIds: previous.filter((person) => !next.some((kept) => kept.id === person.id)).map((person) => person.id),
      ...(item().claim &&
      previous.some((person) => person.id === item().claim?.actor.id) &&
      !next.some((person) => person.id === item().claim?.actor.id)
        ? endedClaim
        : {}),
    }),
  );
  /** People a search brought, by their id, so a new one shows with name and face before the server answers. */
  const peopleSeen = new Map<string, SpaceItemAssignee>();
  /** Removing the person who works on the task ends their claim: your own at once, someone else's after a question. */
  const updateAssignees = async (ids: string[]) => {
    const itemId = item().id;
    const before = assigneesEdit.value();
    const claim = await resolveAssigneeClaim(item().claim, props.currentUserId, before, ids, t);
    if (!claim || item().id !== itemId) return;
    if (claim.claimId) endedClaim = claim;
    await assigneesEdit.update(
      ids.flatMap((id) => {
        const person = before.find((known) => known.id === id) ?? peopleSeen.get(id);
        return person ? [person] : [];
      }),
    );
  };

  type BlockerChange = { itemId: string; add: boolean; id: string };
  const blockerMutation = mutations.create<void, BlockerChange>({
    mutation: async ({ add, id, itemId }, { abortSignal }) => {
      const target = { param: { id: spaceId, itemId }, json: { blockerItemId: id } };
      const response = add
        ? await apiClient[":id"].items[":itemId"].blockers.$post(target, { init: { signal: abortSignal } })
        : await apiClient[":id"].items[":itemId"].blockers.$delete(target, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readResponseError(response, add ? t.addBlockerFailed : t.removeBlockerFailed));
    },
    onError: failed,
  });
  const blockerChoice = (task: { id: string; title: string }) => ({
    value: task.id,
    label: task.title,
    face: { mark: { icon: "square" } },
  });
  const persistedBlockers = () => props.detail.blockedBy.map(({ blocker }) => blocker.id);
  const [blockerIds, setBlockerIds] = createSignal(persistedBlockers());
  const pending: BlockerChange[] = [];
  createEffect(() => {
    const ids = persistedBlockers();
    const itemId = item().id;
    if (!pending.some((change) => change.itemId === itemId)) setBlockerIds(ids);
  });
  const applyBlocker = (ids: string[], change: BlockerChange) =>
    change.add ? [...ids.filter((id) => id !== change.id), change.id] : ids.filter((id) => id !== change.id);
  // One request per edge. A failed press rolls back only its edge, keeping later presses in order.
  const changeBlocker = async (id: string, add: boolean) => {
    const change = { itemId: item().id, id, add };
    pending.push(change);
    setBlockerIds((ids) => applyBlocker(ids, change));
    if (pending.length > 1) return;
    while (pending.length) {
      const current = pending[0]!;
      const result = await blockerMutation.mutate(current);
      pending.shift();
      if (
        result !== "success" &&
        current.itemId === item().id &&
        !pending.some((next) => next.itemId === current.itemId && next.id === current.id)
      )
        setBlockerIds((ids) => applyBlocker(ids, { ...current, add: !current.add }));
    }
    reconcileAfterWrite();
  };
  const updateBlockers = (ids: string[]) => {
    const added = ids.find((id) => !blockerIds().includes(id));
    const removed = blockerIds().find((id) => !ids.includes(id));
    if (added) void changeBlocker(added, true);
    else if (removed) void changeBlocker(removed, false);
  };
  const loadBlockers = async (search: string, context: { signal: AbortSignal; limit: number }) => {
    const response = await apiClient[":id"].items.filter.$post(
      {
        param: { id: spaceId },
        json: { type: "task", status: "all", search, sort: "updated", sortDesc: true, groupBy: "none", page: 1, pageSize: context.limit },
      },
      { init: { signal: context.signal } },
    );
    if (!response.ok) throw new Error(await readResponseError(response, t.searchTasksFailed));
    return { items: (await response.json()).items.filter((candidate) => candidate.id !== item().id).map(blockerChoice) };
  };
  const loadPeople = async (search: string, context: { signal: AbortSignal; limit: number }) => {
    const response = await apiClient[":id"]["assignable-users"].$get(
      { param: { id: spaceId }, query: { search } },
      { init: { signal: context.signal } },
    );
    if (!response.ok) throw new Error(await readResponseError(response, t.loadAssigneesFailed));
    const found = (await response.json()).slice(0, context.limit);
    for (const { uid: _uid, description: _description, ...person } of found) peopleSeen.set(person.id, person);
    return { items: found.map((person) => assigneeChoice(search.includes("@") ? person : { ...person, uid: undefined })) };
  };

  /** Someone else's claim is taken over after one question; the answer belongs to the item it named. */
  const toggleCompleted = async () => {
    const itemId = item().id;
    const completed = !isCompleted();
    const claim = await resolveCompletionClaim(item().claim, props.currentUserId, completed, t);
    if (!claim || item().id !== itemId) return;
    // A shortcut never focuses the button, so a screen reader is told what changed.
    announce(completed ? t.itemCompleted : t.itemReopened);
    // The success path lives in the action, so a retry from the error toast reconciles like the first try.
    completion.change(itemId, { completedAt: completed ? new Date().toISOString() : null }, async () => {
      const saved = await setItemCompleted({ spaceId, itemId, completed, ...claim }, t.updateItemFailed);
      reconcileAfterWrite();
      return { completedAt: saved.completedAt };
    });
  };

  const claimMutation = mutations.create<string | null, "claim" | "release" | "take-over">({
    mutation: async (kind) => {
      const target = { spaceId, itemId: item().id };
      const claim = item().claim;
      if (kind === "claim") {
        await claimTask(target, t);
        return t.youAreOnIt;
      }
      if (!claim) return null;
      if (kind === "release") {
        const note = await promptReleaseNote(t);
        if (note === null) return null;
        await releaseTask(target, claim.id, t, note);
        return t.claimReleased;
      }
      const confirmed = await confirm({
        title: t.takeOverTitle,
        description: t.takeOverHelp({ name: claim.displayName }),
        confirm: t.takeOverClaim,
        cancel: t.cancel,
      });
      if (!confirmed) return null;
      await takeOverTask(target, claim, t);
      return t.claimTakenOver({ name: claim.displayName });
    },
    onSuccess: (message) => {
      if (!message) return;
      toast(message, { status: "ok" });
      reconcileAfterWrite();
    },
    onError: failed,
  });

  type Duplicate = { copy: ItemFormData; create: CreateOnce };
  const duplicateMutation = mutations.create<SpaceItem, Duplicate, Duplicate>({
    onBefore: (duplicate) => duplicate,
    mutation: ({ copy, create }) => create(copy, t.duplicateItemFailed),
    onSuccess: () => {
      toast(t.itemDuplicated, { status: "ok" });
      reconcileAfterWrite();
    },
    onError: (error, duplicate) => {
      retryToast(error.message, () => duplicate && duplicateMutation.mutate(duplicate));
      // The copy can be there although its answer was lost.
      reconcileAfterWrite();
    },
  });
  /** Every press makes another copy. Only "Try again" is another try for the same one. */
  const duplicate = () => {
    const source = item();
    return duplicateMutation.mutate({
      create: createOnce(spaceId, t),
      copy: {
        columnId: source.columnId,
        title: `${source.title} (Copy)`,
        description: source.description ?? undefined,
        startsAt: source.startsAt ?? undefined,
        endsAt: source.endsAt ?? undefined,
        deadline: source.deadline ?? undefined,
        estimatedDurationMinutes: source.estimatedDurationMinutes ?? undefined,
        priority: source.priority ?? undefined,
        assigneeIds: source.assignees?.map((assignee) => assignee.id),
        tagIds: source.tags?.map((tag) => tag.id),
      },
    });
  };

  /** `from` is the item and the event that the detail showed. */
  type DeleteIntent = { target: Parameters<typeof deleteEvents>[1]; from: string; isRetry?: boolean };
  const shownNow = () => [item().id, recurring()?.recurrenceId].join(" ");
  let isGone = false;
  onCleanup(() => {
    isGone = true;
  });
  /** What was pressed and waits until this person's last change is saved. It says so where it was pressed. */
  const [waits, setWaits] = createSignal<string>();
  const waitWords = (pressed: string) => (waits() === pressed ? t.savesLastChange : undefined);
  /**
   * Waits until the detail shows what this person changed before, here or in the calendar: only then does it name an event
   * of a series by what the series is now. `false` when that closed the detail or brought another event into it.
   */
  const isUpToDate = async (): Promise<boolean> => {
    const seriesId = () => recurring()?.seriesItemId ?? item().recurringEventId ?? (item().recurrence && item().id);
    const shown = () => [seriesId(), recurring()?.recurrenceId ?? item().recurrenceId].join(" ");
    const [series, before] = [seriesId(), shown()];
    if (!series) return true;
    await ownChangesRead(series);
    return !isGone && before === shown();
  };
  /** The question or the form that this person opened here; it resolves when the wait before it is over. */
  let opened: Promise<void> | undefined;
  /**
   * Opens a question or the form once the detail is up to date. One at a time: until it is closed, no other press opens
   * one, whatever it is pressed with. Resolves when the wait is over, so an entry of a menu stays in view until then.
   */
  const openUpToDate = (pressed: string, open: () => Promise<void>): Promise<void> => {
    if (opened) return opened;
    const closed = () => {
      opened = undefined;
    };
    setWaits(pressed);
    opened = isUpToDate().then((isReady) => {
      setWaits(undefined);
      if (isReady) void open().finally(closed);
      else closed();
    });
    return opened;
  };
  /** How the series repeats that the shown event belongs to. */
  const seenRepetition = (): Repetition => {
    const seen = item().recurringEventId ? props.detail.seriesRecurrence : repetitionOf(item());
    return seen ? snapshotOf(seen) : null;
  };
  const deleteMutation = mutations.create<void, DeleteIntent, { intent: DeleteIntent }>({
    onBefore: (intent) => ({ intent }),
    mutation: async ({ target, isRetry }) => {
      const removed = await deleteEvents(spaceId, target, { failed: t.deleteItemFailed, changed: t.repetitionChangedNotMoved });
      // The answer to the first try can be lost, and then it is gone at the next one.
      if (removed === "unknown" && !isRetry) throw new Error(t.entryNotFound);
    },
    onSuccess: (_, context) => {
      toast(t.itemDeleted, { status: "ok" });
      // A retry can succeed after the person opened another item; only the deleted item's detail closes.
      if (context?.intent.from === shownNow()) open(baseHref());
      // Closing the detail reads nothing, so the view beside it hears of the change here, not only from a live update.
      reconcileAfterWrite();
    },
    onError: (err, context) =>
      // Another try would name the same series, which is another one now.
      err instanceof ChangedMeanwhileError
        ? failed(readChanged(err))
        : retryToast(err.message, () => context && deleteMutation.mutate({ ...context.intent, isRetry: true })),
  });
  const handleDelete = async (): Promise<void> => {
    if (!deleteMutation.loading()) await openUpToDate(t.deleteItem, askToDelete);
  };
  const askToDelete = async () => {
    const from = shownNow();
    const { id: itemId, title } = item();
    const seriesId = recurring()?.seriesItemId ?? item().recurringEventId;
    const recurrenceId = recurring()?.recurrenceId ?? item().recurrenceId;
    if (seriesId && recurrenceId) {
      const [seen, isAlone] = [seenRepetition(), Boolean(item().recurringEventId)];
      const scope = await askRemovalScope(locale(), { title, startsAt: scheduleStart() ?? recurrenceId, dateConfig: props.dateConfig });
      if (!scope) return;
      // Its series was changed while the detail was read, so nobody knows which event the date is.
      if (scope === "future" && !seen)
        return void failed(readChanged(new ChangedMeanwhileError(t.repetitionChangedNotMoved, "RECURRENCE_CONFLICT")));
      // An event with an item of its own goes by that, whatever became of its date.
      const target = scope === "occurrence" && isAlone ? { itemId } : { seriesId, recurrenceId, scope, seen };
      void deleteMutation.mutate({ target, from });
      return;
    }
    const question = t.deleteItemQuestion({ title });
    const confirmed = await confirm({
      title: t.deleteItem,
      // The series itself is open, so there is no event to choose.
      description: item().recurrence ? `${question} ${t.allSeriesEventsGo}` : question,
      confirm: t.delete,
      danger: true,
    });
    if (confirmed) void deleteMutation.mutate({ target: { itemId }, from });
  };

  const transferMutation = mutations.create<WormholeTransferResult, { itemId: string; wormholeId: string; claim: ClaimFields }>({
    mutation: ({ itemId, wormholeId, claim }, context) =>
      transferThroughWormhole({ sourceSpaceId: spaceId, itemId, wormholeId, claim, signal: context.abortSignal, locale: locale() }),
    onSuccess: (result) => {
      showWormholeTransferToast(result, toast, locale());
      open(baseHref());
      reconcileAfterWrite();
    },
    onError: (error) => {
      if (error.name !== "AbortError") failed(error);
    },
  });
  /** A transfer ends the claim; someone else's is taken over after one question, as for completion. */
  const transferTo = async (wormholeId: string) => {
    const itemId = item().id;
    const claim = await resolveTransferClaim(item().claim, props.currentUserId, t);
    if (claim && item().id === itemId) await transferMutation.mutate({ itemId, wormholeId, claim });
  };

  // The dialog stays open until the save answers, so a failure shows in it with the input still there.
  const handleEdit = (pressed: string = t.when) =>
    openUpToDate(pressed, async () => {
      const saved = await openEditItemDialog({
        space: props.space,
        item: item(),
        columns: props.space.columns,
        tags: props.space.tags,
        dateConfig: props.dateConfig,
        currentUserId: props.currentUserId,
      });
      if (saved) reconcileAfterWrite();
    });

  /** One generated event of the series, changed on its own: the dialog stores it as an override of this event. */
  const editOccurrence = () =>
    openUpToDate(t.onlyThisEvent, async () => {
      const occurrence = recurring();
      if (!occurrence) return;
      const saved = await openEditItemDialog({
        space: props.space,
        item: { ...item(), startsAt: occurrence.startsAt, endsAt: occurrence.endsAt, allDay: occurrence.allDay, recurrence: null },
        columns: props.space.columns,
        tags: props.space.tags,
        dateConfig: props.dateConfig,
        currentUserId: props.currentUserId,
        occurrence: { seriesItemId: occurrence.seriesItemId, recurrenceId: occurrence.recurrenceId, seen: seenRepetition() },
      });
      if (saved) reconcileAfterWrite();
    });
  /** Whether a writer may change what is shown: the item, or for a generated event this one or its whole series. */
  const canEditShown = () => canEditItem() || (props.canWrite && isGeneratedOccurrence());
  /** For a generated event of a series: only this event changes, or every event of the series. */
  const seriesChoice = (): MenuEntry[] => [
    { label: t.onlyThisEvent, icon: "calendar-event", description: waitWords(t.onlyThisEvent), onClick: editOccurrence },
    {
      label: t.allEventsInSeries,
      icon: "repeat",
      description: waitWords(t.allEventsInSeries),
      onClick: () => handleEdit(t.allEventsInSeries),
    },
  ];

  /** Which assignees can still reach the Space; a template keeps only those. Unknown when the check fails. */
  const assigneesWithAccess = async (): Promise<Set<string> | undefined> => {
    try {
      const found = await Promise.all(
        (item().assignees ?? []).map(async (assignee) => {
          const response = await apiClient[":id"]["assignable-users"].$get({
            param: { id: spaceId },
            query: { search: assignee.displayName },
          });
          if (!response.ok) throw new Error(t.loadAssigneesFailed);
          return (await response.json()).some((user) => user.id === assignee.id) ? [assignee.id] : [];
        }),
      );
      return new Set(found.flat());
    } catch {
      return undefined;
    }
  };
  const saveAsTemplate = async () => {
    const { draft, suggestions } = templateFromItem(item(), {
      checklist: props.detail.checklist,
      assigneesWithAccess: await assigneesWithAccess(),
      dateConfig: props.dateConfig,
    });
    const saved = await openTemplateDialog({
      spaceId,
      kind: draft.kind,
      tags: props.space.tags,
      templates: [],
      dateConfig: props.dateConfig,
      locale: locale(),
      draft,
      suggestions,
    });
    if (saved) reconcileAfterWrite();
  };

  const busy = () =>
    updateMutation.loading() ||
    duplicateMutation.loading() ||
    deleteMutation.loading() ||
    transferMutation.loading() ||
    blockerMutation.loading();

  createEffect(() => {
    if (!canEditItem() || busy()) return;
    const itemId = item().id;
    const title = item().title;
    const copy = spaceCommandMessages.resolve([locale()]).t;
    if (!completionBlocked())
      onCleanup(
        registerContextAwareCommand({
          scope: "selection",
          id: `spaces.${itemId}.complete`,
          title: isCompleted() ? t.reopen : copy.complete({ title }),
          description: isCompleted() ? copy.reopenDescription : copy.completeDescription,
          icon: "ti ti-checkbox",
          shortcut: "d",
          action: () => {
            if (item().id === itemId && canEditItem() && !busy() && !completionBlocked()) return toggleCompleted();
          },
        }),
      );
    onCleanup(
      registerContextAwareCommand({
        scope: "selection",
        id: `spaces.${itemId}.edit`,
        title: copy.edit({ title }),
        description: copy.editDescription,
        icon: "ti ti-edit",
        shortcut: "e",
        action: () => {
          if (item().id === itemId && canEditItem() && !busy()) return handleEdit();
        },
      }),
    );
    if (!isEvent())
      onCleanup(
        registerContextAwareCommand({
          scope: "selection",
          id: `spaces.${itemId}.deadline`,
          title: copy.deadlineTitle,
          description: copy.deadlineDescription({ title }),
          icon: "ti ti-calendar",
          action: () => {
            if (item().id !== itemId || !canEditItem()) return;
            beginDue();
            setDueDialog(true);
          },
        }),
      );
    if (!item().assignees?.some((assignee) => assignee.kind === "user" && assignee.id === props.currentUserId))
      onCleanup(
        registerContextAwareCommand({
          scope: "selection",
          id: `spaces.${itemId}.assign`,
          title: t.assignFocusedItem,
          description: copy.assignDescription({ title }),
          icon: "ti ti-user-check",
          shortcut: "m",
          action: () => updateMutation.mutate({ addAssigneeIds: [props.currentUserId] }).then(() => undefined),
        }),
      );
  });

  const cloudId = useCloudIdCopy();
  const claimedHere = () => {
    const actor = item().claim?.actor;
    return actor?.kind === "user" && actor.id === props.currentUserId;
  };
  const canClaim = () => !isEvent() && !isCompleted() && canEditItem();
  const itemMenu = (): MenuEntry[] => [
    ...(canClaim() && !item().claim
      ? [
          {
            label: t.imOnIt,
            icon: "hand-stop",
            disabled: claimMutation.loading() || completionBlocked(),
            onClick: () => void claimMutation.mutate("claim"),
          },
        ]
      : []),
    ...(props.canWrite ? [{ label: t.comment, icon: "message", onClick: () => requestAnimationFrame(focusComment) }] : []),
    ...(isEvent() && canEditItem()
      ? [
          {
            label: isCompleted() ? t.reopen : t.markComplete,
            icon: isCompleted() ? "arrow-back-up" : "circle-check",
            disabled: busy() || completionBlocked(),
            onClick: () => void toggleCompleted(),
          },
        ]
      : []),
    ...(canEditItem()
      ? [
          {
            label: t.editItem,
            icon: "pencil",
            keys: menuKeys("e"),
            description: waitWords(t.editItem),
            onClick: () => handleEdit(t.editItem),
          },
          { label: t.duplicateItem, icon: "copy", onClick: () => void duplicate() },
          { label: t.saveAsTemplate, icon: "template", onClick: () => void saveAsTemplate() },
        ]
      : []),
    ...(canEditItem() && canTransferThroughWormhole(item())
      ? props.route.wormholes().flatMap((wormhole) =>
          wormhole.target
            ? [
                {
                  label: t.moveTo({ space: wormhole.target.spaceName, column: wormhole.target.columnName }),
                  icon: "arrow-bounce",
                  onClick: () => void transferTo(wormhole.id),
                },
              ]
            : [],
        )
      : []),
    ...(cloudId.available()
      ? [
          {
            label: cloudIdMessages.resolve([locale()]).t.copy,
            icon: "id",
            onClick: () => cloudId.copy({ type: "spaces.item", id: item().id }),
          },
        ]
      : []),
    ...(canEditShown()
      ? [{ label: t.deleteItem, icon: "trash", danger: true, description: waitWords(t.deleteItem), onClick: handleDelete }]
      : []),
  ];

  // The snapshot's time on the server and in the first browser picture, then the browser's clock.
  const [now, setNow] = createSignal(props.now ? Date.parse(props.now) : Date.now());
  onMount(() => setNow(Date.now()));
  /**
   * When a task is due, short as the frame writes it: "Today, 12:00 · in 1 h 20 min", "Tomorrow · …", else its day
   * ("Tue, Dec 1"); a due time within 24 hours says how far in hours and minutes, a farther one in calendar days or weeks.
   */
  const dueParts = (deadline: string) => {
    const dateOnly = isDateOnlyDeadline(deadline);
    const days = daysUntilDeadline(deadline, new Date(now()), props.dateConfig);
    const day =
      days === 0 ? t.today : days === 1 ? t.tomorrow : formatDeadline(deadlineDayKey(deadline, props.dateConfig), props.dateConfig);
    const when = dateOnly ? day : `${day}, ${dates.formatTime(deadline, props.dateConfig)}`;
    const minutes = Math.round((Date.parse(deadline) - now()) / 60_000);
    const relative =
      !dateOnly && Math.abs(minutes) < 24 * 60
        ? (minutes >= 0 ? t.inDuration : t.agoDuration)({ duration: formatEstimate(Math.max(1, Math.abs(minutes))) })
        : days === 0 || days === 1
          ? undefined
          : daysAway(days, props.dateConfig?.locale ?? locale());
    return { when, relative };
  };
  /** The due date as words in a sentence ("Overdue since …"): the day and how far, apart by a dot. */
  const due = (deadline: string) => {
    const { when, relative } = dueParts(deadline);
    return relative ? `${when} · ${relative}` : when;
  };
  /** The due date as the frame's fact shows it: the day and time, then how far in a quiet voice ("Today, 12:00 in 1 h"). */
  const dueFace = (deadline: string) => {
    const { when, relative } = dueParts(deadline);
    return (
      <>
        {when}
        <Show when={relative}>
          {(far) => (
            <>
              {" "}
              {/* it wraps as a whole, never within "in 3 weeks" */}
              <Text muted>{far().replaceAll(" ", "\u00a0")}</Text>
            </>
          )}
        </Show>
      </>
    );
  };
  /** An open task whose day (or time) has passed: its due date reads in the danger tone, with the word. */
  const overdue = (deadline: string) =>
    !isCompleted() &&
    (isDateOnlyDeadline(deadline)
      ? deadline < deadlineDayKey(new Date(now()).toISOString(), props.dateConfig)
      : Date.parse(deadline) < now());
  /** A stored colour goes into a style only as a hex colour (#4367). */
  const hex = (value: string | null | undefined) => (value && /^#[0-9a-f]{3,8}$/i.test(value) ? value : undefined);
  /** Every tag of the item; they wrap. */
  const TagChips = () => (
    <span class="it-tags">
      <For each={itemTags()}>
        {(tag) => (
          <Chip tag color={tag.color ?? undefined}>
            {tag.name}
          </Chip>
        )}
      </For>
    </span>
  );
  const dueWords = (deadline: string) =>
    overdue(deadline) ? (
      <Text tone="bad" weight="medium">
        {t.overdueSince({ when: due(deadline) })}
      </Text>
    ) : (
      dueFace(deadline)
    );
  const priorityLabel = (priority: string | null) =>
    priority === "urgent" ? t.urgent : priority === "high" ? t.high : priority === "medium" ? t.medium : priority === "low" ? t.low : null;
  const priorityWords = (priority: string) => (
    <Text tone={priority === "urgent" ? "bad" : priority === "high" ? "warn" : undefined}>{priorityLabel(priority)}</Text>
  );
  /** Where a status stands on the way to done, as its sign: the first open one, one in between, or a closed one. */
  const statusIcon = (entry: SpaceColumn | undefined) =>
    entry?.isDone ? "circle-check" : entry?.id === props.space.columns.find((column) => !column.isDone)?.id ? "circle" : "progress";
  const column = () => props.space.columns.find((entry) => entry.id === columnEdit.value());
  const itemTags = () =>
    tagsEdit
      .value()
      .map((id) => props.space.tags.find((entry) => entry.id === id))
      .filter((tag) => tag !== undefined);
  const recurrenceSummary = () =>
    summarizeRecurrence(item().recurrence, {
      startsAt: scheduleStart(),
      allDay: recurring()?.allDay ?? item().allDay,
      dateConfig: props.dateConfig,
    });
  const [deadlineDay, setDeadlineDay] = createSignal("");
  const [deadlineTime, setDeadlineTime] = createSignal("");
  const [dueOpen, setDueOpen] = createSignal(false);
  let dueForm: HTMLFormElement | undefined;
  const dueTyped = createTypedFields();
  const beginDue = () => {
    const value = deadlineEdit.value();
    setDeadlineDay(value ? datePart(value, props.dateConfig) : "");
    setDeadlineTime(value && !isDateOnlyDeadline(value) ? dates.formatTime(value, props.dateConfig) : "");
  };
  const dueFields = () => (
    <form
      ref={(form) => {
        dueForm = form;
        // Enter saves: the button stands outside the form, in the foot of the panel. This runs before the field reads its
        // text on Enter, so `saveDue` asks the fields. `requestSubmit()` would ask the browser first, which only knows
        // what the fields held before.
        form.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" || event.defaultPrevented || isComposingKey(event) || !(event.target instanceof HTMLInputElement))
            return;
          event.preventDefault();
          saveDue();
        });
      }}
      onSubmit={(event) => {
        event.preventDefault();
        saveDue();
      }}
    >
      <dueTyped.Fields>
        <Field.Row>
          <Field label={t.date} name="due-day" required>
            <DateInput value={deadlineDay()} timeZone={props.dateConfig?.timeZone} onInput={setDeadlineDay} />
          </Field>
          <Field label={t.time} name="due-time" optional={t.optional}>
            <TimeInput value={deadlineTime()} placeholder="09:00" onInput={setDeadlineTime} />
          </Field>
        </Field.Row>
      </dueTyped.Fields>
    </form>
  );
  const saveDue = () => {
    if (!dueTyped.check() || !dueForm?.reportValidity() || !deadlineDay()) return;
    const value = deadlineEdit.value();
    // Keep seconds and the original side of a repeated hour when the wall time did not change.
    if (
      !value ||
      datePart(value, props.dateConfig) !== deadlineDay() ||
      (isDateOnlyDeadline(value) ? "" : dates.formatTime(value, props.dateConfig)) !== deadlineTime()
    ) {
      void deadlineEdit.update(deadlineTime() ? instantFromLocalDateTime(deadlineDay(), deadlineTime(), props.dateConfig) : deadlineDay());
    }
    setDueOpen(false);
    setDueDialog(false);
  };
  /** The "Change due date" command's dialog, as main asked for the due date from the command palette. */
  const [dueDialog, setDueDialog] = createSignal(false);
  const [estimateText, setEstimateText] = createSignal("");
  const [editingEstimate, setEditingEstimate] = createSignal(false);
  const minutes = () => (estimateText() === "" ? null : Number(estimateText()));
  const estimateValid = () => {
    const value = minutes();
    return value === null || (Number.isInteger(value) && value >= 1 && value <= MAX_ESTIMATED_DURATION_MINUTES);
  };
  const saveEstimate = () => {
    if (!estimateValid()) return;
    setEditingEstimate(false);
    void estimateEdit.update(minutes());
  };

  /** When an event takes place, as the frame writes it ("Tue 1 Dec, 13:00–14:00"): its day by the weekday, the year only
   * where it is another one, and its hours; a whole day stands without them. */
  const eventWhen = () => {
    const start = scheduleStart()!;
    const end = scheduleEnd()!;
    const year = (iso: string) => new Date(iso).getUTCFullYear();
    const day = (iso: string) =>
      new Intl.DateTimeFormat(props.dateConfig?.locale ?? locale(), {
        weekday: "short",
        day: "numeric",
        month: "short",
        ...(year(iso) === year(props.now ?? new Date().toISOString()) ? {} : { year: "numeric" }),
        timeZone: props.dateConfig?.timeZone,
      }).format(new Date(iso));
    const sameDay = dates.formatDateKey(new Date(start), props.dateConfig) === dates.formatDateKey(new Date(end), props.dateConfig);
    if (recurring()?.allDay ?? item().allDay) {
      const range = dateOnlyRange(start, end, props.dateConfig);
      return range.start === range.end
        ? day(start)
        : `${day(start)} – ${day(dates.parseCalendarDate(range.end!, props.dateConfig).toISOString())}`;
    }
    return sameDay
      ? `${day(start)}, ${dates.formatTime(start, props.dateConfig)}–${dates.formatTime(end, props.dateConfig)}`
      : `${day(start)}, ${dates.formatTime(start, props.dateConfig)} – ${day(end)}, ${dates.formatTime(end, props.dateConfig)}`;
  };
  /** What the facts do not say: a completed item stands in a done status, so the line below the title never repeats it. */
  const quietLine = () =>
    [
      completionBlocked() ? t.openDependencies({ count: activeBlockerCount() }) : undefined,
      recurring() ? t.thisOccurrence : undefined,
      props.canWrite ? undefined : t.readOnly,
    ]
      .filter(Boolean)
      .join(" · ");
  /** Since when someone works on the task: the time today, else the day. */
  const claimedWhen = (claimedAt: string) => {
    const dateConfig = { ...props.dateConfig, locale: props.dateConfig?.locale ?? locale() };
    return dates.formatDateKey(claimedAt, dateConfig) === dates.formatDateKey(new Date(now()), dateConfig)
      ? dates.formatTime(claimedAt, dateConfig)
      : dates.formatDate(claimedAt, dateConfig);
  };

  /**
   * A fact is its sign in one column and its words after it, the same as plain text and inside the control that changes
   * it, so every line starts on one edge. What is not set yet reads quietly and says what a press adds.
   */
  const Face = (face: { sign: JSXElement; unset?: boolean; linkAlone?: boolean; children: JSXElement }) => (
    <span class="it-fv" classList={{ "it-unset": face.unset }}>
      <span class="it-fi">{face.sign}</span>
      <span class="it-ft" data-link-alone={face.linkAlone ? "" : undefined}>
        {face.children}
      </span>
    </span>
  );
  const sign = (name: string) => <Icon name={name} tone="subtle" />;
  const Editable = (fact: { plain: JSXElement; children: JSXElement }) => (
    <Show when={canEditItem()} fallback={<span class="it-plain">{fact.plain}</span>}>
      {fact.children}
    </Show>
  );
  /**
   * What the form changes (when, where, how often): a press opens it, for one event of a series after its choice. The
   * key "e" has no place of its own, so its wait shows at the time.
   */
  const InForm = (fact: { label: string; children: JSXElement }) => (
    <Show when={canEditShown()} fallback={<span class="it-plain">{fact.children}</span>}>
      <Show
        when={isGeneratedOccurrence()}
        fallback={
          <Button variant="text" busy={waits() === fact.label} onClick={() => void handleEdit(fact.label)}>
            {fact.children}
          </Button>
        }
      >
        <Menu variant="text" items={seriesChoice()}>
          {fact.children}
        </Menu>
      </Show>
    </Show>
  );
  const StatusFace = () => (
    <Face sign={<Icon name={statusIcon(column())} color={hex(column()?.color)} tone="subtle" />}>{column()?.name ?? "—"}</Face>
  );
  const estimateWords = () => {
    const value = estimateEdit.value();
    return value ? `${t.estimate} · ${formatEstimate(value)}` : undefined;
  };
  const Fact = (fact: { label: string; wide?: boolean; start?: boolean; when?: unknown; children: JSXElement }) => (
    <Show when={fact.when === undefined || fact.when}>
      <div classList={{ "it-wide": fact.wide, "it-start": fact.start }}>
        <dt>{fact.label}</dt>
        <dd>{fact.children}</dd>
      </div>
    </Show>
  );

  const people = () => assigneesEdit.value();
  const person = (assignee: SpaceItemAssignee): Person => ({
    name: assignee.displayName,
    image: cloudAvatarImage({ kind: assignee.kind, userId: assignee.id, avatarHash: assignee.avatarHash }),
  });
  const PeopleFace = () => {
    const names = () => people().map((assignee) => assignee.displayName);
    return (
      <Face
        unset={people().length === 0}
        sign={
          <Show when={people().length > 0} fallback={sign("user")}>
            <Show when={people().length > 1} fallback={<Avatar {...person(people()[0]!)} decorative />}>
              {/* two faces at most: the words beside them count the rest */}
              <Avatar.Stack people={people().slice(0, 2).map(person)} label={names().join(", ")} />
            </Show>
          </Show>
        }
      >
        <span class="it-person" title={names().join(", ")}>
          <span>{names()[0] ?? t.nobodyAssigned}</span>
          <Show when={names().length > 1}>{` +${names().length - 1}`}</Show>
        </span>
      </Face>
    );
  };

  /** Open tasks this one waits for first; more than three stay behind one press. */
  const [blockersOpen, setBlockersOpen] = createSignal(false);
  const orderedBlockers = () =>
    [...props.detail.blockedBy].sort(
      (left, right) => Number(Boolean(left.blocker.completedAt)) - Number(Boolean(right.blocker.completedAt)),
    );
  const visibleBlockers = () => (blockersOpen() ? orderedBlockers() : orderedBlockers().slice(0, 3));
  const hasBlockers = () => props.detail.blockedBy.length > 0 || hiddenBlockers() > 0;
  const TaskLine = (line: { task: { id: string; title: string; completedAt?: string | null }; children?: JSXElement }) => (
    <li>
      <Icon
        name={line.task.completedAt ? "square-check" : "square"}
        label={line.task.completedAt ? t.completed : t.active}
        tone={line.task.completedAt ? "app" : "subtle"}
      />
      <Link class="it-nm" href={itemHref(line.task.id)} onNavigate={({ href }) => open(href)}>
        {line.task.title}
      </Link>
      {line.children}
    </li>
  );

  const references = () => {
    const all = props.detail.references;
    return [
      ...all.filter((reference) => reference.ref.type === "spaces.item"),
      ...all.filter((reference) => reference.ref.type !== "spaces.item"),
    ];
  };
  const comments = useItemComments({
    spaceId,
    itemId: () => item().id,
    target: () => props.detail.commentTarget,
    initialPage: props.detail.comments,
    retryToast,
  });
  // The menu can jump to the editor even when the discussion is below a long checklist.
  const focusComment = () => {
    const composer = document.querySelector<HTMLElement>('[data-k2-part="Pane"][data-detail] .it-composer');
    composer?.scrollIntoView({ block: "center" });
    composer?.querySelector<HTMLElement>('[contenteditable="true"], textarea, [role="textbox"]')?.focus();
  };
  // The row for a new subtask, opened from the ways to add something; another item starts without it.
  const [addingEntry, setAddingEntry] = createSignal(false);
  createEffect(
    on(
      () => item().id,
      () => setAddingEntry(false),
      { defer: true },
    ),
  );
  /** Without a subtask the checklist goes; the focus moves to the ways to add something, where a first one starts. */
  const focusAdds = () =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-k2-part="Pane"][data-detail] .it-adds.it-pad button')?.focus({ preventScroll: true }),
    );
  const hasTags = () => itemTags().length > 0 || (canEditItem() && props.space.tags.length > 0);
  const canReact = () => !isGeneratedOccurrence() && canEditItem();
  const ReactionBar = () => (
    <ItemReactions
      spaceId={spaceId}
      itemId={item().id}
      reactions={item().reactions}
      canReact={canReact()}
      notices={reactionNotices}
      first={t.reaction}
    />
  );
  const actions = () => (
    <>
      <Show when={isGeneratedOccurrence() && canEditShown()}>
        <Menu icon="pencil" items={seriesChoice()}>
          {t.editItem}
        </Menu>
      </Show>
      <Menu label={t.moreItemActions} items={itemMenu()} />
    </>
  );
  return (
    <Pane
      detail
      ownHead
      backActions={actions()}
      width={{ min: 360, default: 480 }}
      label={item().title}
      scrollKey={props.route.scrollKey()}
      back={{ label: props.spaceName, href: baseHref(), onNavigate: () => props.route.close() }}
    >
      <Canvas label={t.keyFacts}>
        <div class="it-scope">
          <ItemHead
            mark={
              <Show
                when={!isEvent() && canEditItem()}
                fallback={
                  <Icon
                    name={isEvent() ? "calendar-event" : isCompleted() ? "square-check" : "square"}
                    label={isEvent() ? t.event : isCompleted() ? t.completed : t.active}
                    tone="subtle"
                  />
                }
              >
                <Tick
                  size="title"
                  label={isCompleted() ? t.reopen : t.markComplete}
                  checked={isCompleted()}
                  disabled={busy() || completionBlocked()}
                  onChange={() => void toggleCompleted()}
                />
              </Show>
            }
            title={
              <ItemTitle
                itemId={item().id}
                value={item().title}
                canEdit={canEditItem()}
                drafts={props.route.commentDrafts}
                save={saveTitle}
              />
            }
            meta={
              quietLine() && (
                <>
                  {quietLine()}
                  <Show when={recurring()}>
                    {" · "}
                    <Link class="it-series" href={seriesHref()} onNavigate={({ href }) => open(href)}>
                      {t.viewSeries}
                    </Link>
                  </Show>
                </>
              )
            }
            actions={
              <>
                {actions()}
                {props.close()}
              </>
            }
          >
            {/* Mockup werkstatt v6, `aufgabe`: two columns of facts, each with its sign; a fact that needs more room takes
                its own line. Editors see what is not set yet as a quiet way to set it, readers only what is set. */}
            <dl class="it-dfacts">
              <Fact label={t.status}>
                <Editable plain={<StatusFace />}>
                  <Menu
                    variant="text"
                    items={[
                      {
                        title: t.status,
                        choice: columnEdit.value(),
                        onChoose: (value) => void chooseStatus(value),
                        items: props.space.columns.map((entry) => ({
                          label: entry.name,
                          value: entry.id,
                          icon: statusIcon(entry),
                          color: hex(entry.color),
                        })),
                      },
                    ]}
                  >
                    <StatusFace />
                  </Menu>
                </Editable>
              </Fact>
              <Fact label={isEvent() ? t.participants : t.assignedPeople} when={canEditItem() || people().length > 0}>
                <Editable plain={<PeopleFace />}>
                  <Picker
                    label={isEvent() ? t.participants : t.assignedPeople}
                    placeholder={t.findPerson}
                    noResults={t.nobodyFound}
                    value={people().map((assignee) => assignee.id)}
                    known={people().map(assigneeChoice)}
                    load={loadPeople}
                    onChange={(ids) => void updateAssignees(ids)}
                  >
                    <PeopleFace />
                  </Picker>
                </Editable>
              </Fact>
              <Fact label={t.when} start when={isEvent()}>
                <InForm label={t.when}>
                  <Face sign={sign("calendar-event")}>{eventWhen()}</Face>
                </InForm>
              </Fact>
              <Fact label={t.location} when={isEvent() && item().location}>
                <InForm label={t.location}>
                  <Face sign={sign("map-pin")}>{item().location}</Face>
                </InForm>
              </Fact>
              <Fact label={t.url} wide when={isEvent() && item().url}>
                <span class="it-plain">
                  <Face sign={sign("link")} linkAlone>
                    <Text href={item().url!}>{item().url}</Text>
                  </Face>
                </span>
              </Fact>
              <Fact label={t.repeatTerm} wide when={isEvent() && recurrenceSummary()}>
                <InForm label={t.repeatTerm}>
                  <Face sign={sign("repeat")}>{recurrenceSummary()}</Face>
                </InForm>
              </Fact>
              <Fact label={t.due} when={!isEvent() && (canEditItem() || deadlineEdit.value())}>
                <Editable plain={<Face sign={sign("calendar-event")}>{dueWords(deadlineEdit.value()!)}</Face>}>
                  <Popover
                    variant="text"
                    title={t.due}
                    open={dueOpen()}
                    onOpenChange={(open) => {
                      if (open) beginDue();
                      setDueOpen(open);
                    }}
                    content={dueFields()}
                    foot={
                      <>
                        <Button
                          onClick={() => {
                            void deadlineEdit.update(null);
                            setDueOpen(false);
                          }}
                        >
                          {t.clear}
                        </Button>
                        <Button variant="primary" onClick={saveDue}>
                          {t.save}
                        </Button>
                      </>
                    }
                  >
                    <Face sign={sign("calendar-event")} unset={!deadlineEdit.value()}>
                      <Show when={deadlineEdit.value()} fallback={t.noDeadline}>
                        {(deadline) => dueWords(deadline())}
                      </Show>
                    </Face>
                  </Popover>
                </Editable>
              </Fact>
              <Fact label={t.priority} when={!isEvent() && (canEditItem() || priorityEdit.value())}>
                <Editable plain={<Face sign={sign("flag")}>{priorityWords(priorityEdit.value()!)}</Face>}>
                  <Menu
                    variant="text"
                    items={[
                      {
                        title: t.priority,
                        choice: priorityEdit.value() ?? "none",
                        onChoose: (value) => void priorityEdit.update(value === "none" ? null : value),
                        items: priorityChoices(locale()).map((choice) => ({
                          label: choice.value ? choice.label : t.noPriority,
                          value: choice.value || "none",
                          icon: choice.icon,
                        })),
                      },
                    ]}
                  >
                    <Face sign={sign("flag")} unset={!priorityEdit.value()}>
                      <Show when={priorityEdit.value()} fallback={t.noPriority}>
                        {(priority) => priorityWords(priority())}
                      </Show>
                    </Face>
                  </Menu>
                </Editable>
              </Fact>
              <Fact label={t.estimate} wide when={!isEvent() && (canEditItem() || estimateEdit.value())}>
                <Editable plain={<Face sign={sign("clock")}>{estimateWords()}</Face>}>
                  <Popover
                    variant="text"
                    title={t.estimate}
                    open={editingEstimate()}
                    onOpenChange={(open) => {
                      if (open) setEstimateText(String(estimateEdit.value() ?? ""));
                      setEditingEstimate(open);
                    }}
                    content={
                      <Field label={t.minutes} name="estimate" error={!estimateValid() ? t.validEstimate : undefined}>
                        <Input
                          type="number"
                          min={1}
                          max={MAX_ESTIMATED_DURATION_MINUTES}
                          value={estimateText()}
                          onInput={setEstimateText}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter" || isComposingKey(event)) return;
                            event.preventDefault();
                            saveEstimate();
                          }}
                        />
                      </Field>
                    }
                    foot={
                      <Button variant="primary" disabled={!estimateValid()} onClick={saveEstimate}>
                        {t.save}
                      </Button>
                    }
                  >
                    <Face sign={sign("clock")} unset={!estimateEdit.value()}>
                      {estimateWords() ?? t.addEstimate}
                    </Face>
                  </Popover>
                </Editable>
              </Fact>
              {/* A Space without tags has none to add. */}
              <Fact label={t.tags} start when={hasTags()}>
                <Editable
                  plain={
                    <Face sign={sign("tags")}>
                      <TagChips />
                    </Face>
                  }
                >
                  <Picker
                    label={t.tags}
                    placeholder={t.findTag}
                    noResults={t.noTagFound}
                    options={props.space.tags.map((tag) => ({ value: tag.id, label: tag.name, color: hex(tag.color) }))}
                    value={tagsEdit.value()}
                    onChange={(ids) => void tagsEdit.update(ids)}
                  >
                    <Face sign={sign("tags")} unset={itemTags().length === 0}>
                      <Show when={itemTags().length > 0} fallback={t.addTags}>
                        <TagChips />
                      </Show>
                    </Face>
                  </Picker>
                </Editable>
              </Fact>
              <Fact label={t.reactions} start={!hasTags()} when={canReact() || (!isGeneratedOccurrence() && !!item().reactions?.length)}>
                <ReactionBar />
              </Fact>
              <Show when={!isEvent() && item().claim}>
                {(claim) => (
                  <Fact label={t.claimed} wide>
                    <span class="it-plain">
                      <Face sign={sign("hand-stop")}>
                        {claim().displayName}{" "}
                        <Text muted>
                          {t.claimedSince} {claimedWhen(claim().claimedAt)}
                        </Text>
                      </Face>
                    </span>
                    <Show when={canClaim()}>
                      <span class="it-fact-deed">
                        <Button
                          variant="text"
                          busy={claimMutation.loading()}
                          onClick={() => void claimMutation.mutate(claimedHere() ? "release" : "take-over")}
                        >
                          {claimedHere() ? t.releaseClaim : t.takeOverClaim}
                        </Button>
                      </span>
                    </Show>
                  </Fact>
                )}
              </Show>
              <Fact label={t.blockedBy} wide when={!isEvent() && (canEditItem() || hasBlockers())}>
                <Editable plain={<Face sign={sign("git-branch")}>{t.blockedBy}</Face>}>
                  <Picker
                    label={hasBlockers() ? t.addDependency : t.blockedBy}
                    placeholder={t.searchTasks}
                    noResults={t.noTaskFound}
                    value={blockerIds()}
                    known={props.detail.blockedBy.map(({ blocker }) => blockerChoice(blocker))}
                    load={loadBlockers}
                    onChange={updateBlockers}
                  >
                    <Face sign={sign("git-branch")} unset={!hasBlockers()}>
                      {hasBlockers() ? t.blockedBy : t.addDependency}
                    </Face>
                  </Picker>
                </Editable>
                <Show when={hasBlockers()}>
                  <ul class="it-tasks">
                    <For each={visibleBlockers()}>
                      {(dependency) => (
                        <TaskLine task={dependency.blocker}>
                          <Show when={canEditItem()}>
                            <span class="it-rowx">
                              <Button
                                danger
                                variant="ghost"
                                icon="x"
                                label={t.removeBlockerNamed({ title: dependency.blocker.title })}
                                disabled={blockerMutation.loading()}
                                onClick={() => void changeBlocker(dependency.blocker.id, false)}
                              />
                            </span>
                          </Show>
                        </TaskLine>
                      )}
                    </For>
                    <Show when={hiddenBlockers() > 0}>
                      <li class="it-rest">{t.hiddenBlockers({ count: hiddenBlockers() })}</li>
                    </Show>
                    <Show when={orderedBlockers().length > 3}>
                      <li>
                        <Button variant="text" onClick={() => setBlockersOpen(!blockersOpen())}>
                          {blockersOpen() ? t.fewerDependencies : t.moreDependencies({ count: orderedBlockers().length - 3 })}
                        </Button>
                      </li>
                    </Show>
                  </ul>
                </Show>
              </Fact>
              <Fact label={t.blocks} wide when={!isEvent() && props.detail.blocks.length > 0}>
                <span class="it-plain">
                  <Face sign={sign("git-merge")}>{t.blocks}</Face>
                </span>
                <ul class="it-tasks">
                  <For each={props.detail.blocks}>{(dependency) => <TaskLine task={dependency.dependent} />}</For>
                </ul>
              </Fact>
            </dl>
          </ItemHead>

          <Show when={canEditShown() || item().description}>
            <ItemDescription
              itemId={item().id}
              itemTitle={item().title}
              value={item().description}
              canEdit={canEditItem()}
              choice={
                isGeneratedOccurrence() && canEditShown() ? (
                  <Menu variant="text" items={seriesChoice()}>
                    {item().description ? t.editDescription : t.addDescription}
                  </Menu>
                ) : undefined
              }
              drafts={props.route.commentDrafts}
              save={async (itemId, description, expectedDescription, signal) => {
                const json = { description, expectedDescription };
                const response = await sendPastPage(json, (init) =>
                  apiClient[":id"].items[":itemId"].$patch({ param: { id: spaceId, itemId }, json }, { init: { ...init, signal } }),
                );
                if (response.ok) return reconcileAfterWrite();
                const say = { changed: { DESCRIPTION_CONFLICT: t.descriptionChanged }, failed: t.updateItemFailed };
                throw readChanged(await readSaveError(response, say));
              }}
            />
          </Show>

          <Show when={!isEvent()}>
            <TaskChecklistSection
              spaceId={spaceId}
              itemId={item().id}
              itemTitle={item().title}
              entries={props.detail.checklist}
              canWrite={canEditItem()}
              adding={addingEntry()}
              onAdding={(adding) => {
                setAddingEntry(adding);
                if (!adding && props.detail.checklist.length === 0) focusAdds();
              }}
              onEmptied={focusAdds}
              onChanged={reconcileAfterWrite}
            />
          </Show>

          <Show when={!isEvent() && props.detail.work?.progress}>
            {(note) => (
              <section class="it-sec" aria-label={t.workProgress}>
                <h3 class="it-sh">{t.workProgress}</h3>
                <Prose markdown={note().content} />
              </section>
            )}
          </Show>
          <Show when={!isEvent() && props.detail.work?.result}>
            {(result) => (
              <section class="it-sec" aria-label={t.workResult}>
                <h3 class="it-sh">{t.workResult}</h3>
                <Prose markdown={result().content} />
                <Show when={result().commit}>
                  {(commit) => <Facts items={[{ label: t.commit, value: commit(), mono: true, copy: commit() }]} />}
                </Show>
              </section>
            )}
          </Show>

          {/* Files, links and Cloud resources in one list, and below it one row of equal ways to add something. */}
          <Show
            when={canEditItem() || references().length || props.detail.links.length || (!isEvent() && props.detail.attachments.length > 0)}
          >
            <div class="it-resources" data-port="">
              <TaskAttachmentsSection
                spaceId={spaceId}
                itemId={item().id}
                attachments={isEvent() ? [] : props.detail.attachments}
                canWrite={!isEvent() && canEditItem()}
                onChanged={reconcileAfterWrite}
              >
                {(addFile) => (
                  <ItemLinksSection
                    spaceId={spaceId}
                    itemId={item().id}
                    references={references()}
                    invitation={
                      isEvent() && canEditItem() && props.mailIntegrationAvailable
                        ? { title: item().title, initial: props.detail.invitationContext }
                        : undefined
                    }
                    links={props.detail.links}
                    canEdit={canEditItem()}
                    before={
                      <>
                        <Show when={!isEvent() && props.detail.checklist.length === 0 && !addingEntry()}>
                          <Button variant="text" icon="checkbox" onClick={() => setAddingEntry(true)}>
                            {t.checklist}
                          </Button>
                        </Show>
                        {addFile}
                      </>
                    }
                    onChanged={reconcileAfterWrite}
                  />
                )}
              </TaskAttachmentsSection>
            </div>
          </Show>

          {/* What it is comes first, then who said and did what: comments, then the history. */}
          <Show when={props.canWrite || comments.page().total > 0}>
            <CommentsSection
              drafts={props.route.commentDrafts}
              spaceId={spaceId}
              itemId={props.detail.commentTarget.itemId}
              itemTitle={item().title}
              recurrenceId={props.detail.commentTarget.recurrenceId}
              comments={comments.page().items}
              total={comments.page().total}
              loading={comments.query.loading()}
              hasMore={comments.page().hasNext}
              loadingMore={comments.query.loadingMore()}
              refreshing={comments.query.refreshing()}
              loadingRows={comments.query.pages().at(-1)?.items.length ?? 1}
              loaded={comments.query.pages().length > 0}
              loadError={comments.query.error()?.message}
              onLoadMore={() => comments.query.loadMore()}
              onRetry={comments.retry}
              currentUserId={props.currentUserId}
              onUpdate={comments.refresh}
              dateConfig={props.dateConfig}
              canWrite={props.canWrite}
            />
          </Show>

          <ItemHistorySection
            spaceId={spaceId}
            itemId={props.detail.commentTarget.itemId}
            first={props.detail.history}
            now={now()}
            dateConfig={props.dateConfig}
          />

          <section class="it-sec" data-port="" aria-label={isEvent() ? t.moreAboutEvent : t.moreAboutTask}>
            <h3 class="it-sh">{isEvent() ? t.moreAboutEvent : t.moreAboutTask}</h3>
            <Facts
              fixedLabels
              items={[
                { label: t.created, value: dates.formatDateTime(item().createdAt, props.dateConfig) },
                { label: t.updated, value: dates.formatDateTime(item().updatedAt, props.dateConfig) },
                { label: "ID", value: item().id, mono: true, copy: item().id },
              ]}
            />
          </section>
        </div>
      </Canvas>
      <Show when={dueDialog()}>
        <Dialog
          title={t.due}
          open
          onOpenChange={(open) => !open && setDueDialog(false)}
          foot={
            <>
              <Button
                onClick={() => {
                  void deadlineEdit.update(null);
                  setDueDialog(false);
                }}
              >
                {t.clear}
              </Button>
              <Button variant="primary" onClick={saveDue}>
                {t.save}
              </Button>
            </>
          }
        >
          {dueFields()}
        </Dialog>
      </Show>
    </Pane>
  );
}

type JSXElement = import("solid-js").JSX.Element;
