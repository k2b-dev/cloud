import { accessMemberEntries } from "@k2b/cloud/access/ui";
import { cloudAvatarImage } from "@k2b/cloud/account/ui";
import { cloudIdMessages, useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { type DateContext, dates } from "@k2b/stdlib";
import { mutation as mutations, optimistic } from "@k2b/stdlib/solid";
import { announce, useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Canvas,
  Chip,
  confirm,
  DateInput,
  Dialog,
  Disclosure,
  type Fact,
  Facts,
  Failed,
  Field,
  Inline,
  Input,
  Loading,
  Lookup,
  Menu,
  type MenuEntry,
  menuKeys,
  Pane,
  type Person,
  Popover,
  Prose,
  Row,
  Text,
  TimeInput,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import {
  isPlayableVideoType,
  MAX_ESTIMATED_DURATION_MINUTES,
  type SpaceDetail,
  type SpaceItem,
  type WormholeTransferResult,
} from "@/contracts";
import { deadlineDayKey, formatDeadline, isDateOnlyDeadline } from "@/presentation/deadline";
import { summarizeRecurrence } from "@/presentation/recurrence";
import { spaceCommandMessages } from "../../../../commands";
import { createRetryToasts } from "../../../lib/feedback";
import { readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import { openTemplateDialog } from "../edit/TemplateDialog";
import { templateFromItem } from "../edit/template-from-item";
import { formatEstimate, itemPeople } from "../list/ItemRow";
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
import { openEditItemDialog } from "../shared/editItem";
import { dateOnlyRange, datePart, instantFromLocalDateTime } from "../shared/item-form/date";
import ItemReactions from "../shared/reactions/ItemReactions.port";
import { createReactionToasts } from "../shared/reactions/reaction-toasts";
import {
  invalidateSpacesData,
  requestSpacesRouteNavigation,
  SPACES_DETAIL_POSITIONS_EVENT,
  type SpacesDetailPosition,
} from "../workspace/workspace-events";
import type { SpaceItemDetail } from "../workspace/workspace-types";
import { canTransferThroughWormhole, showWormholeTransferToast, transferThroughWormhole } from "../wormhole-transfer";
import CommentsSection from "./CommentsSection.port";
import EventInvitations from "./EventInvitations.port";
import ItemHead from "./ItemHead.port";
import ItemHistorySection from "./ItemHistorySection.port";
import ItemLinksSection from "./ItemLinksSection.port";
import type { useItemDetailRoute } from "./item-detail-route";
import TaskAttachmentsSection from "./TaskAttachmentsSection.port";
import TaskChecklistSection from "./TaskChecklistSection.port";
import { useItemComments } from "./use-item-comments";

type Shared = {
  space: SpaceDetail;
  currentUserId: string;
  dateConfig?: DateContext;
  canWrite: boolean;
  mailIntegrationAvailable: boolean;
  /** Whether the edit form asks the assistant for a task estimate; decided on the server for this person. */
  estimateSuggestions?: boolean;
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
  /** Where the item open on the server stands among the view's rows, for the head's first picture; none if unknown. */
  initialPosition?: { itemId: string; position: number; count: number } | null;
};

/** "today", "tomorrow", "in 3 days" for a date-only deadline, counted in whole days from today in the app timezone. */
const daysAway = (deadline: string, now: number, dateConfig: DateContext | undefined, locale: string): string => {
  const day = (key: string) => Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));
  const today = deadlineDayKey(new Date(now).toISOString(), dateConfig);
  const days = Math.round((day(deadline) - day(today)) / 86_400_000);
  const format = new Intl.RelativeTimeFormat(dateConfig?.locale ?? locale, { numeric: "auto" });
  return Math.abs(days) < 7 ? format.format(days, "day") : format.format(Math.round(days / 7), "week");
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
          head={<Bar end={closeButton()} />}
        >
          <Show
            when={props.route.error()}
            fallback={
              <>
                <Loading rows={1} lines={2} lead="avatar" />
                <Facts loading fixedLabels items={[t.due, t.assigned, t.status].map((label) => ({ label, value: "" }))} />
              </>
            }
          >
            {(error) => <Failed text={`${t.couldNotLoadDetails}: ${error().message}`} onRetry={props.route.retry} />}
          </Show>
        </Pane>
      }
    >
      {/* Not keyed: a refreshed snapshot of the same item keeps its editors, focus and drafts. */}
      {(detail) => (
        <ItemDetail
          {...props}
          detail={detail()}
          close={closeButton}
          // the head's arrows step as J and K do from inside the detail: the next item's name takes the focus
          stepTo={(direction) => {
            if (props.route.step(direction)) setTitleWanted(true);
          }}
        />
      )}
    </Show>
  );
}

function ItemDetail(props: Props & { detail: SpaceItemDetail; close: () => JSXElement; stepTo: (direction: 1 | -1) => void }) {
  const locale = useLocale();
  const t = useSpaceMessages();
  const toast = useToast();
  const retryToast = createRetryToasts(toast);
  const reactionNotices = createReactionToasts();
  const item = () => props.detail.item;
  const spaceId = props.space.id;
  const baseHref = () => props.route.baseHref();
  const recurring = () => props.detail.recurringContext;
  const reconcileAfterWrite = (): void => void invalidateSpacesData().catch(() => retryToast(t.itemRefreshFailed, reconcileAfterWrite));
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
  const isCompleted = () => !!completion.item(item()).completedAt;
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

  const patchItem = async (data: Record<string, unknown>) => {
    const res = await apiClient[":id"].items[":itemId"].$patch({ param: { id: spaceId, itemId: item().id }, json: data });
    if (!res.ok) throw new Error(await readResponseError(res, t.updateItemFailed));
    return (await res.json()) as SpaceItem;
  };
  const updateMutation = mutations.create<SpaceItem, Record<string, unknown>>({
    mutation: patchItem,
    onSuccess: () => reconcileAfterWrite(),
    onError: failed,
  });

  /**
   * One property edited in place: the value shows at once and falls back when the write fails. Edits made while a
   * save runs are not lost: the last one is saved next, so ticking two tags in a row keeps both.
   */
  const createPropertyEdit = <T,>(current: () => T, patch: (value: T) => Record<string, unknown>) => {
    const [value, setValue] = createSignal<T>(current());
    createEffect(() => {
      const next = current();
      setValue(() => next);
    });
    let saved = false;
    const mutation = mutations.create<SpaceItem, { next: T; previous: T }, { previous: T }>({
      onBefore: (intent) => ({ previous: intent.previous }),
      mutation: (intent) => patchItem(patch(intent.next)),
      onSuccess: () => {
        saved = true;
        reconcileAfterWrite();
      },
      onError: (err, context) => {
        if (context) setValue(() => context.previous);
        failed(err);
      },
      onAbort: (context) => {
        if (context) setValue(() => context.previous);
      },
    });
    const same = (left: T, right: T) => JSON.stringify(left) === JSON.stringify(right);
    let saving = false;
    let waiting: { next: T } | undefined;
    const update = async (next: T) => {
      if (saving) {
        waiting = { next };
        setValue(() => next);
        return;
      }
      let intent = { next, previous: value() };
      if (same(intent.next, intent.previous)) return;
      saving = true;
      try {
        for (;;) {
          saved = false;
          setValue(() => intent.next);
          await mutation.mutate(intent);
          const queued = waiting;
          waiting = undefined;
          if (!saved || !queued || same(queued.next, intent.next)) break;
          intent = { next: queued.next, previous: intent.next };
        }
      } finally {
        saving = false;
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
  const columnEdit = createPropertyEdit(
    () => item().columnId,
    (columnId) => ({ columnId }),
  );

  /** Removing the person who works on the task ends their claim: your own at once, someone else's after a question. */
  const updateAssignees = async (assigneeIds: string[]) => {
    const itemId = item().id;
    const before = item().assignees?.map((assignee) => assignee.id) ?? [];
    const delta = {
      addAssigneeIds: assigneeIds.filter((id) => !before.includes(id)),
      removeAssigneeIds: before.filter((id) => !assigneeIds.includes(id)),
    };
    const claim = await resolveAssigneeClaim(item().claim, props.currentUserId, item().assignees ?? [], assigneeIds, t);
    if (claim && item().id === itemId) await updateMutation.mutate({ ...delta, ...claim });
  };

  const blockerMutation = mutations.create<void, { add: boolean; id: string }>({
    mutation: async ({ add, id }, { abortSignal }) => {
      const target = { param: { id: spaceId, itemId: item().id }, json: { blockerItemId: id } };
      const response = add
        ? await apiClient[":id"].items[":itemId"].blockers.$post(target, { init: { signal: abortSignal } })
        : await apiClient[":id"].items[":itemId"].blockers.$delete(target, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readResponseError(response, add ? t.addBlockerFailed : t.removeBlockerFailed));
    },
    onSuccess: () => reconcileAfterWrite(),
    onError: failed,
  });
  const loadBlockers = async (search: string, context: { signal: AbortSignal; limit: number }) => {
    const response = await apiClient[":id"].items.filter.$post(
      {
        param: { id: spaceId },
        json: { type: "task", status: "all", search, sort: "updated", sortDesc: true, groupBy: "none", page: 1, pageSize: context.limit },
      },
      { init: { signal: context.signal } },
    );
    if (!response.ok) throw new Error(await readResponseError(response, t.searchTasksFailed));
    const excluded = new Set([item().id]);
    return {
      items: (await response.json()).items
        .filter((candidate) => !excluded.has(candidate.id))
        .map((candidate) => ({ value: candidate.id, label: candidate.title })),
    };
  };
  const loadPeople = async (search: string, context: { signal: AbortSignal; limit: number }) => {
    const response = await apiClient[":id"]["assignable-users"].$get(
      { param: { id: spaceId }, query: { search } },
      { init: { signal: context.signal } },
    );
    if (!response.ok) throw new Error(await readResponseError(response, t.loadAssigneesFailed));
    return { items: (await response.json()).slice(0, context.limit).map((user) => ({ value: user.id, label: user.displayName })) };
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

  const duplicateMutation = mutations.create<SpaceItem, void>({
    mutation: async () => {
      const source = item();
      const res = await apiClient[":id"].items.$post({
        param: { id: spaceId },
        json: {
          requestKey: crypto.randomUUID(),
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
      if (!res.ok) throw new Error(await readResponseError(res, t.duplicateItemFailed));
      return res.json();
    },
    onSuccess: () => {
      toast(t.itemDuplicated, { status: "ok" });
      reconcileAfterWrite();
    },
    onError: failed,
  });

  type DeleteIntent = { itemId: string };
  const deleteMutation = mutations.create<void, DeleteIntent, { intent: DeleteIntent }>({
    onBefore: (intent) => ({ intent }),
    mutation: async ({ itemId }) => {
      const res = await apiClient[":id"].items[":itemId"].$delete({ param: { id: spaceId, itemId } });
      if (!res.ok) throw new Error(await readResponseError(res, t.deleteItemFailed));
    },
    onSuccess: (_, context) => {
      toast(t.itemDeleted, { status: "ok" });
      // A retry can succeed after the person opened another item; only the deleted item's detail closes.
      if (context?.intent.itemId === item().id) open(baseHref());
      else reconcileAfterWrite();
    },
    onError: (err, context) => retryToast(err.message, () => context && deleteMutation.mutate(context.intent)),
  });
  const handleDelete = async () => {
    if (deleteMutation.loading()) return;
    const itemId = item().id;
    const confirmed = await confirm({ title: t.deleteItem, description: t.deleteItemQuestion({ title: item().title }), confirm: t.delete });
    if (confirmed) void deleteMutation.mutate({ itemId });
  };

  const transferMutation = mutations.create<WormholeTransferResult, { itemId: string; wormholeId: string; claim: ClaimFields }>({
    mutation: ({ itemId, wormholeId, claim }, context) =>
      transferThroughWormhole({ sourceSpaceId: spaceId, itemId, wormholeId, claim, signal: context.abortSignal, locale: locale() }),
    onSuccess: (result) => {
      showWormholeTransferToast(result, toast, locale());
      open(baseHref());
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
  let editing = false;
  const handleEdit = async () => {
    if (editing) return;
    editing = true;
    try {
      const saved = await openEditItemDialog({
        spaceId,
        item: item(),
        columns: props.space.columns,
        tags: props.space.tags,
        dateConfig: props.dateConfig,
        currentUserId: props.currentUserId,
        estimateSuggestion: Boolean(props.estimateSuggestions) && !isEvent(),
      });
      if (saved) reconcileAfterWrite();
    } finally {
      editing = false;
    }
  };

  /** One generated event of the series, changed on its own: the dialog stores it as an override of this event. */
  const editOccurrence = async () => {
    const occurrence = recurring();
    if (editing || !occurrence) return;
    editing = true;
    try {
      const saved = await openEditItemDialog({
        spaceId,
        item: { ...item(), startsAt: occurrence.startsAt, endsAt: occurrence.endsAt, allDay: occurrence.allDay, recurrence: null },
        columns: props.space.columns,
        tags: props.space.tags,
        dateConfig: props.dateConfig,
        currentUserId: props.currentUserId,
        occurrence: { seriesItemId: occurrence.seriesItemId, recurrenceId: occurrence.recurrenceId },
      });
      if (saved) reconcileAfterWrite();
    } finally {
      editing = false;
    }
  };
  /** Whether a writer may change what is shown: the item, or for a generated event this one or its whole series. */
  const canEditShown = () => canEditItem() || (props.canWrite && isGeneratedOccurrence());
  /**
   * The section's edit deed ("Edit item", "Edit"): for a generated event of a series it asks once whether only this
   * event changes or every event of the series (the calendar's choice; the series' own items stay as they are).
   */
  const editTrigger = (label: string) =>
    isGeneratedOccurrence() ? (
      <Menu
        icon="pencil"
        items={[
          { label: t.onlyThisEvent, icon: "calendar-event", onClick: () => void editOccurrence() },
          { label: t.allEventsInSeries, icon: "repeat", onClick: () => void handleEdit() },
        ]}
      >
        {label}
      </Menu>
    ) : (
      <Button icon="pencil" onClick={() => void handleEdit()}>
        {label}
      </Button>
    );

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
  /** An event shows its record (created, updated, ID), who has access and its history once asked for in "…" (the frame
   * shows none of them); a task shows them always. */
  const [eventRecord, setEventRecord] = createSignal(false);
  const itemMenu = (): MenuEntry[] => [
    ...(canEditItem()
      ? [
          { label: t.editItem, icon: "pencil", keys: menuKeys("e"), onClick: () => void handleEdit() },
          { label: t.duplicateItem, icon: "copy", onClick: () => void duplicateMutation.mutate() },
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
    ...(isEvent() && !eventRecord() ? [{ label: t.showDetailsAccessHistory, icon: "history", onClick: () => setEventRecord(true) }] : []),
    ...(canEditItem() ? [{ label: t.deleteItem, icon: "trash", danger: true, onClick: () => void handleDelete() }] : []),
  ];

  const column = () => props.space.columns.find((entry) => entry.id === columnEdit.value());
  const priorityLabel = (priority: string | null) =>
    priority === "urgent" ? t.urgent : priority === "high" ? t.high : priority === "medium" ? t.medium : priority === "low" ? t.low : null;
  // The snapshot's time on the server and in the first browser picture, then the browser's clock.
  const [now, setNow] = createSignal(props.now ? Date.parse(props.now) : Date.now());
  onMount(() => setNow(Date.now()));
  /**
   * When a task is due, short as the frame writes it: "Today, 12:00 · in 1 h 20 min", "Tomorrow · …", else its day
   * ("Tue, Dec 1"); a due time within a day says how far in hours and minutes, a farther one in days or weeks.
   */
  const dueParts = (deadline: string) => {
    const dateOnly = isDateOnlyDeadline(deadline);
    const dayNumber = (key: string) =>
      Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))) / 86_400_000;
    const key = deadlineDayKey(deadline, props.dateConfig);
    const days = dayNumber(key) - dayNumber(deadlineDayKey(new Date(now()).toISOString(), props.dateConfig));
    const day = days === 0 ? t.today : days === 1 ? t.tomorrow : formatDeadline(key, props.dateConfig);
    const when = dateOnly ? day : `${day}, ${dates.formatTime(deadline, props.dateConfig)}`;
    const minutes = Math.round((Date.parse(deadline) - now()) / 60_000);
    const relative = dateOnly
      ? days === 0 || days === 1
        ? undefined
        : daysAway(deadline, now(), props.dateConfig, locale())
      : Math.abs(minutes) < 24 * 60
        ? (minutes >= 0 ? t.inDuration : t.agoDuration)({ duration: formatEstimate(Math.max(1, Math.abs(minutes))) })
        : dates.formatTimeSpan(deadline, { ...props.dateConfig, base: new Date(now()) });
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
              <Text muted>{far()}</Text>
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
  const dueText = (deadline: string | null) =>
    !deadline ? (
      t.noDeadline
    ) : overdue(deadline) ? (
      <Text tone="bad" weight="medium">
        {t.overdueSince({ when: due(deadline) })}
      </Text>
    ) : (
      dueFace(deadline)
    );
  /** A stored colour goes into a style only as a hex colour (#4367). */
  const hex = (value: string | null | undefined) => (value && /^#[0-9a-f]{3,8}$/i.test(value) ? value : undefined);
  /** Urgent and high stand out in their tone; medium and low are quiet words with the flag. */
  const priorityChip = (priority: string | null) => {
    const label = priorityLabel(priority);
    if (!label) return t.noPriority;
    return priority === "urgent" ? (
      <Chip status="bad" icon="flag">
        {label}
      </Chip>
    ) : priority === "high" ? (
      <Chip status="warn" icon="flag">
        {label}
      </Chip>
    ) : (
      <Chip icon="flag">{label}</Chip>
    );
  };
  const itemTags = () =>
    tagsEdit
      .value()
      .map((id) => props.space.tags.find((entry) => entry.id === id))
      .filter((tag) => tag !== undefined);
  /** The item's tags as chips; `first` keeps a button's label on one line: its first tags and "+n" for the rest. */
  const tagChips = (first?: number) => (
    <Inline>
      <For each={first === undefined ? itemTags() : itemTags().slice(0, first)}>
        {(tag) => (
          <Chip tag color={tag.color ?? undefined}>
            {tag.name}
          </Chip>
        )}
      </For>
      <Show when={first !== undefined && itemTags().length > first}>{`+${itemTags().length - first!}`}</Show>
    </Inline>
  );
  const recurrenceSummary = () =>
    summarizeRecurrence(item().recurrence, {
      startsAt: scheduleStart(),
      allDay: recurring()?.allDay ?? item().allDay,
      dateConfig: props.dateConfig,
    });
  const tagNames = () =>
    tagsEdit
      .value()
      .map((id) => props.space.tags.find((tag) => tag.id === id)?.name)
      .filter(Boolean)
      .join(", ");
  const [deadlineDay, setDeadlineDay] = createSignal("");
  const [deadlineTime, setDeadlineTime] = createSignal("");
  const [dueOpen, setDueOpen] = createSignal(false);
  let dueForm: HTMLFormElement | undefined;
  const beginDue = () => {
    const value = deadlineEdit.value();
    setDeadlineDay(value ? datePart(value, props.dateConfig) : "");
    setDeadlineTime(value && !isDateOnlyDeadline(value) ? dates.formatTime(value, props.dateConfig) : "");
  };
  const dueFields = () => (
    <form
      ref={dueForm}
      onSubmit={(event) => {
        event.preventDefault();
        saveDue();
      }}
    >
      <Field.Row>
        <Field label={t.date} name="due-day" required>
          <DateInput value={deadlineDay()} timeZone={props.dateConfig?.timeZone} onInput={setDeadlineDay} />
        </Field>
        <Field label={t.time} name="due-time" optional={t.optional}>
          <TimeInput value={deadlineTime()} placeholder="09:00" onInput={setDeadlineTime} />
        </Field>
      </Field.Row>
    </form>
  );
  const saveDue = () => {
    if (!dueForm?.reportValidity() || !deadlineDay()) return;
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
  const [estimateOpen, setEstimateOpen] = createSignal(false);
  const estimateValid = () => {
    const minutes = Number(estimateText());
    return Number.isInteger(minutes) && minutes > 0 && minutes <= MAX_ESTIMATED_DURATION_MINUTES;
  };

  /** A property's value, and for editors the control that changes it in place. */
  const editable = (text: JSXElement, control: () => JSXElement) => (canEditItem() ? control() : text);
  const names = () => itemPeople(item());
  const people = () => names().join(", ");
  // A button keeps its whole label on one line: the first person and "+n" for the rest, all of them in the picker.
  // The frame names them by their first names ("Robin, Sam"); from three on the first and "+n" (all of them in the picker).
  const firstName = (name: string) => name.split(/\s+/)[0] ?? name;
  const peopleLabel = () => (names().length > 2 ? `${firstName(names()[0]!)} +${names().length - 1}` : names().map(firstName).join(", "));
  // k2b-ui gap: no answer (RSVP) on an avatar; Spaces keeps no answers of participants yet either.
  const stack = () =>
    names().length > 0 ? <Avatar.Stack people={names().map((name): Person => ({ name }))} max={4} label={people()} /> : undefined;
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
  /** The quiet line under the name: its kind, its Space, and its state where it is not simply open. */
  const quietLine = () =>
    [
      isEvent() ? t.event : t.task,
      props.spaceName,
      isCompleted() ? t.completed : completionBlocked() ? t.blockedByCount({ count: activeBlockerCount() }) : undefined,
      recurring() ? t.thisOccurrence : undefined,
      props.canWrite ? undefined : t.readOnly,
    ]
      .filter(Boolean)
      .join(" · ");
  const facts = (): Fact[] => {
    const claim = item().claim;
    const dateConfig = { ...props.dateConfig, locale: props.dateConfig?.locale ?? locale() };
    const claimedWhen = claim
      ? dates.formatDateKey(claim.claimedAt, dateConfig) === dates.formatDateKey(new Date(now()), dateConfig)
        ? dates.formatTime(claim.claimedAt, dateConfig)
        : dates.formatDate(claim.claimedAt, dateConfig)
      : "";
    const schedule: Fact[] = isEvent()
      ? [
          ...(item().location ? [{ label: t.location, value: item().location! }] : []),
          ...(item().url ? [{ label: t.url, value: <Text href={item().url!}>{item().url}</Text> }] : []),
          ...(recurrenceSummary() ? [{ label: t.repeatTerm, value: recurrenceSummary()! }] : []),
        ]
      : [];
    return [
      ...schedule,
      // Editors see the empty rows as places to set them in place; readers see only what is set. A Space without tags
      // has nothing to add, so its empty Tags row stays away for editors too.
      ...((canEditItem() && props.space.tags.length > 0) || tagNames()
        ? [
            {
              label: t.tags,
              value: editable(tagChips(), () => (
                <Menu
                  variant="text"
                  disabled={props.space.tags.length === 0}
                  items={props.space.tags.map((tag) => ({
                    label: tag.name,
                    checked: tagsEdit.value().includes(tag.id),
                    onClick: () =>
                      void tagsEdit.update(
                        tagsEdit.value().includes(tag.id) ? tagsEdit.value().filter((id) => id !== tag.id) : [...tagsEdit.value(), tag.id],
                      ),
                  }))}
                >
                  {tagNames() ? tagChips(1) : t.addValue}
                </Menu>
              )),
            },
          ]
        : []),
      ...(!isEvent() && (canEditItem() || priorityEdit.value())
        ? [
            {
              label: t.priority,
              value: editable(priorityChip(priorityEdit.value()), () => (
                <Menu
                  variant="text"
                  items={[
                    {
                      title: t.priority,
                      choice: priorityEdit.value() ?? "none",
                      onChoose: (value) => void priorityEdit.update(value === "none" ? null : value),
                      items: [
                        { label: t.urgent, value: "urgent" },
                        { label: t.high, value: "high" },
                        { label: t.medium, value: "medium" },
                        { label: t.low, value: "low" },
                        { label: t.noPriority, value: "none" },
                      ],
                    },
                  ]}
                >
                  {priorityChip(priorityEdit.value())}
                </Menu>
              )),
            },
          ]
        : []),
      ...(!isEvent() && (canEditItem() || estimateEdit.value())
        ? [
            {
              label: t.estimate,
              value: editable(estimateEdit.value() ? formatEstimate(estimateEdit.value()!) : "", () => (
                <Popover
                  variant="text"
                  title={t.estimate}
                  open={estimateOpen()}
                  onOpenChange={(open) => {
                    if (open) setEstimateText(String(estimateEdit.value() ?? ""));
                    setEstimateOpen(open);
                  }}
                  content={
                    <>
                      <Field
                        label={t.estimate}
                        name="estimate"
                        optional="min"
                        error={estimateText() && !estimateValid() ? t.invalidEstimate : undefined}
                      >
                        <Input
                          type="number"
                          min={1}
                          max={MAX_ESTIMATED_DURATION_MINUTES}
                          value={estimateText()}
                          onInput={setEstimateText}
                        />
                      </Field>
                      <Bar
                        end={
                          <>
                            <Button
                              onClick={() => {
                                void estimateEdit.update(null);
                                setEstimateOpen(false);
                              }}
                            >
                              {t.clear}
                            </Button>
                            <Button
                              disabled={!estimateValid()}
                              onClick={() => {
                                if (!estimateValid()) return;
                                void estimateEdit.update(Number(estimateText()));
                                setEstimateOpen(false);
                              }}
                            >
                              {t.save}
                            </Button>
                          </>
                        }
                      />
                    </>
                  }
                >
                  {estimateEdit.value() ? formatEstimate(estimateEdit.value()!) : t.noEstimate}
                </Popover>
              )),
            },
          ]
        : []),
      ...(claim && !isEvent()
        ? [
            {
              label: t.claimed,
              value: (
                <>
                  <Avatar
                    name={claim.displayName}
                    image={cloudAvatarImage({ kind: claim.actor.kind, userId: claim.actor.id, avatarHash: claim.avatarHash })}
                    decorative
                  />
                  <span>{claim.displayName}</span>
                  <Text muted>
                    {t.claimedSince} {claimedWhen}
                  </Text>
                </>
              ),
            },
          ]
        : []),
    ];
  };

  /** Open blockers first; more than three wait behind one press. */
  const [blockersOpen, setBlockersOpen] = createSignal(false);
  const orderedBlockers = () =>
    [...props.detail.blockedBy].sort(
      (left, right) => Number(Boolean(left.blocker.completedAt)) - Number(Boolean(right.blocker.completedAt)),
    );
  const visibleBlockers = () => (blockersOpen() ? orderedBlockers() : orderedBlockers().slice(0, 3));
  const references = () => {
    const all = props.detail.references;
    return [
      ...all.filter((reference) => reference.ref.type === "spaces.item"),
      ...all.filter((reference) => reference.ref.type !== "spaces.item"),
    ];
  };
  const hasMedia = () =>
    props.detail.attachments.some((attachment) => attachment.kind === "image" || isPlayableVideoType(attachment.mimeType));
  const comments = useItemComments({
    spaceId,
    itemId: () => item().id,
    target: () => props.detail.commentTarget,
    initialPage: props.detail.comments,
    retryToast,
  });
  /**
   * The phone foot's Comment: the comment field of the open item, in view and focused. A field that still reads takes the
   * focus as its text box, which starts its editor; an open editor takes it itself.
   */
  const focusComment = () => {
    const composer = document.querySelector<HTMLElement>('[data-k2-part="Pane"][data-detail] .it-composer');
    composer?.scrollIntoView({ block: "center" });
    composer?.querySelector<HTMLElement>('[contenteditable="true"], textarea, [role="textbox"]')?.focus();
  };
  // The server's answer for the item it opened, so its picture and the browser's first one agree; the drawn rows answer
  // from the next frame on.
  const [position, setPosition] = createSignal<SpacesDetailPosition | null>(
    props.initialPosition && props.initialPosition.itemId === props.detail.item.id
      ? { position: props.initialPosition.position, count: props.initialPosition.count }
      : null,
  );
  createEffect(() => {
    if (!props.steppable) return;
    // the item shown and its refreshed snapshot: the view marks the new row in the same turn, so ask after it drew
    props.detail;
    const frame = requestAnimationFrame(() => setPosition(props.route.position() ?? position()));
    onCleanup(() => cancelAnimationFrame(frame));
  });
  onMount(() => {
    if (!props.steppable) return;
    const again = () => setPosition(props.route.position());
    window.addEventListener(SPACES_DETAIL_POSITIONS_EVENT, again);
    onCleanup(() => window.removeEventListener(SPACES_DETAIL_POSITIONS_EVENT, again));
  });
  const claimAction = () => {
    const claim = item().claim;
    if (isEvent() || isCompleted() || !canEditItem()) return undefined;
    if (!claim)
      return (
        <Button busy={claimMutation.loading()} disabled={completionBlocked()} onClick={() => void claimMutation.mutate("claim")}>
          {t.imOnIt}
        </Button>
      );
    return claim.actor.kind === "user" && claim.actor.id === props.currentUserId ? (
      <Button busy={claimMutation.loading()} onClick={() => void claimMutation.mutate("release")}>
        {t.releaseClaim}
      </Button>
    ) : (
      <Button busy={claimMutation.loading()} onClick={() => void claimMutation.mutate("take-over")}>
        {t.takeOverClaim}
      </Button>
    );
  };

  return (
    <Pane
      detail
      width={{ min: 360, default: 480 }}
      label={item().title}
      scrollKey={props.route.scrollKey()}
      back={{ label: props.spaceName, href: baseHref(), onNavigate: () => props.route.close() }}
      footFixed
      footPhoneOnly
      foot={
        <Show when={props.canWrite || canEditItem()}>
          <Show when={props.canWrite}>
            <Button icon="message" onClick={focusComment}>
              {t.comment}
            </Button>
          </Show>
          {/* the claim of the head's bar, which the phone's head leaves out (mockup v6, frame "task" at 390) */}
          {claimAction()}
          <Show when={canEditItem()}>
            {/* not the primary variant: the foot is hidden on wide screens, and a hidden primary reads as a lost main action */}
            <Button
              icon={isCompleted() ? "arrow-back-up" : completionBlocked() ? "lock" : "check"}
              disabled={busy() || completionBlocked()}
              onClick={() => void toggleCompleted()}
            >
              {isCompleted() ? t.reopen : t.markComplete}
            </Button>
          </Show>
        </Show>
      }
      // No head of the pane: the item's own head (ItemHead.port.tsx) carries the mockup's bar on the Space's tint.
    >
      {/* The open item's head, ported from the approved mockup v6 (frame "task", ItemHead.port.tsx, item.port.css): on
          the Space's tint its bar – the step through the view, where it stands, its deeds – then its kind's mark, its
          name, one quiet line, and the three key facts side by side: when, who and its status, each changed in place by
          an editor. */}
      <Canvas label={t.keyFacts}>
        {/* the Space's colour for the head's tint and its mark; a port writes no style, so its Canvas hands it down */}
        <div class="it-scope" style={{ "--it-c": hex(props.space.color) }}>
          <ItemHead
            icon={isEvent() ? "calendar-event" : "circle-check"}
            title={item().title}
            step={props.steppable ? { position: position(), go: props.stepTo } : undefined}
            meta={
              <>
                {quietLine()}
                <Show when={recurring()}>
                  {" · "}
                  <a
                    class="it-series"
                    href={seriesHref()}
                    onClick={(event) => {
                      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      open(seriesHref());
                    }}
                  >
                    {t.viewSeries}
                  </a>
                </Show>
              </>
            }
            actions={
              <>
                {/* on the phone the claim stands in the foot (item.port.css), beside Comment and Mark complete */}
                <span class="it-claim">{claimAction()}</span>
                {/* Tasks and events alike are marked done, as on main; the D key does the same. On the phone the foot's
                  Mark complete stands for it (`floats`). */}
                <Show when={canEditItem()}>
                  <Button
                    icon={isCompleted() ? "arrow-back-up" : completionBlocked() ? "lock" : "circle-check"}
                    disabled={busy() || completionBlocked()}
                    floats
                    onClick={() => void toggleCompleted()}
                  >
                    {isCompleted() ? t.reopen : t.markComplete}
                  </Button>
                </Show>
                <Menu label={t.moreItemActions} items={itemMenu()} />
                {props.close()}
              </>
            }
          >
            <dl class="it-dfacts">
              <div>
                <dt>{isEvent() ? t.when : t.due}</dt>
                <dd>
                  {isEvent()
                    ? eventWhen()
                    : editable(dueText(deadlineEdit.value()), () => (
                        <Popover
                          variant="text"
                          title={t.due}
                          open={dueOpen()}
                          onOpenChange={(open) => {
                            if (open) beginDue();
                            setDueOpen(open);
                          }}
                          content={
                            <>
                              {dueFields()}
                              <Bar
                                end={
                                  <>
                                    <Button
                                      onClick={() => {
                                        void deadlineEdit.update(null);
                                        setDueOpen(false);
                                      }}
                                    >
                                      {t.clear}
                                    </Button>
                                    <Button onClick={() => void saveDue()}>{t.save}</Button>
                                  </>
                                }
                              />
                            </>
                          }
                        >
                          {dueText(deadlineEdit.value())}
                        </Popover>
                      ))}
                </dd>
              </div>
              <div>
                <dt>{isEvent() ? t.participants : t.assignedPeople}</dt>
                <dd>
                  {stack()}
                  {editable((isEvent() ? names().length || undefined : people()) || "—", () => (
                    <Popover
                      variant="text"
                      title={isEvent() ? t.participants : t.assignedPeople}
                      content={
                        <Lookup
                          label={t.searchPeople}
                          value={(item().assignees ?? []).map((assignee) => assignee.id)}
                          known={(item().assignees ?? []).map((assignee) => ({ value: assignee.id, label: assignee.displayName }))}
                          load={loadPeople}
                          onChange={(ids) => void updateAssignees(ids)}
                        />
                      }
                    >
                      {(isEvent() ? names().length || undefined : peopleLabel()) || t.nobodyAssigned}
                    </Popover>
                  ))}
                </dd>
              </div>
              <div>
                <dt>{t.status}</dt>
                <dd>
                  {editable(
                    <span class="it-state">
                      <span class="it-sdot" style={{ "--it-s": hex(column()?.color) }} />
                      {column()?.name ?? "—"}
                    </span>,
                    () => (
                      <Menu
                        variant="text"
                        items={[
                          {
                            title: t.status,
                            choice: columnEdit.value(),
                            onChoose: (value) => void columnEdit.update(value),
                            items: props.space.columns.map((entry) => ({ label: entry.name, value: entry.id })),
                          },
                        ]}
                      >
                        <span class="it-state">
                          <span class="it-sdot" style={{ "--it-s": hex(column()?.color) }} />
                          {column()?.name ?? "—"}
                        </span>
                      </Menu>
                    ),
                  )}
                </dd>
              </div>
            </dl>
          </ItemHead>
          {/* The frame's sections under the head (item.port.css): a head with the title, a quiet count and the section's
            deed at its end; then the section's own form. */}
          <section class="it-sec" aria-label={t.properties}>
            <h3 class="it-sh">
              {t.properties}
              <Show when={canEditShown()}>
                <span class="it-sh-act">{editTrigger(t.editItem)}</span>
              </Show>
            </h3>
            <Facts fixedLabels items={facts()} />
            {/* The discussion starts with the reactions; a generated occurrence of a series has none of its own. The chips
              and their lazy emoji picker come from the shared v2 Reactions part. */}
            <Show when={!isGeneratedOccurrence() && (canEditItem() || (item().reactions?.length ?? 0) > 0)}>
              <div class="it-reacts">
                <ItemReactions
                  spaceId={spaceId}
                  itemId={item().id}
                  reactions={item().reactions}
                  canReact={canEditItem()}
                  notices={reactionNotices}
                />
              </div>
            </Show>
          </section>

          <Show
            when={
              !isEvent() && (canEditItem() || props.detail.blockedBy.length > 0 || props.detail.blocks.length > 0 || hiddenBlockers() > 0)
            }
          >
            <section class="it-sec" aria-label={t.blockedBy}>
              <h3 class="it-sh">
                {t.blockedBy}
                <em>{props.detail.blockedBy.length + hiddenBlockers()}</em>
                {/* the way to add a blocker is the section's deed, in its head as the frame's "Link task" */}
                <Show when={canEditItem()}>
                  <span class="it-sh-act">
                    <Popover
                      icon="plus"
                      title={t.addTaskBlocker}
                      content={
                        <Lookup
                          label={t.blockerSearchPlaceholder}
                          value={props.detail.blockedBy.map((dependency) => dependency.blocker.id)}
                          known={props.detail.blockedBy.map((dependency) => ({
                            value: dependency.blocker.id,
                            label: dependency.blocker.title,
                          }))}
                          load={loadBlockers}
                          onChange={(ids) => {
                            const before = props.detail.blockedBy.map((dependency) => dependency.blocker.id);
                            const added = ids.find((id) => !before.includes(id));
                            const removed = before.find((id) => !ids.includes(id));
                            if (added) void blockerMutation.mutate({ add: true, id: added });
                            else if (removed) void blockerMutation.mutate({ add: false, id: removed });
                          }}
                        />
                      }
                    >
                      {t.addBlockerShort}
                    </Popover>
                  </span>
                </Show>
              </h3>
              <Show when={hiddenBlockers() > 0}>
                <p class="it-quiet">{t.hiddenBlockers({ count: hiddenBlockers() })}</p>
              </Show>
              <For each={visibleBlockers()}>
                {(dependency) => (
                  <div class="it-drow">
                    <i class={`ti ti-${dependency.blocker.completedAt ? "circle-check" : "lock"} it-lead`} aria-hidden="true" />
                    <a
                      class="it-nm"
                      href={itemHref(dependency.blocker.id)}
                      onClick={(event) => {
                        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                        event.preventDefault();
                        open(itemHref(dependency.blocker.id));
                      }}
                    >
                      {dependency.blocker.title}
                    </a>
                    <span class="it-meta">{dependency.blocker.completedAt ? t.completed : t.active}</span>
                    <Show when={canEditItem()}>
                      <span class="it-end">
                        <Button
                          variant="ghost"
                          icon="x"
                          label={t.removeBlockerNamed({ title: dependency.blocker.title })}
                          disabled={blockerMutation.loading()}
                          onClick={() => void blockerMutation.mutate({ add: false, id: dependency.blocker.id })}
                        />
                      </span>
                    </Show>
                  </div>
                )}
              </For>
              <For each={props.detail.blocks}>
                {(dependency) => (
                  <div class="it-drow">
                    <span class="it-meta">{t.blocks}</span>
                    <a
                      class="it-nm"
                      href={itemHref(dependency.dependent.id)}
                      onClick={(event) => {
                        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                        event.preventDefault();
                        open(itemHref(dependency.dependent.id));
                      }}
                    >
                      {dependency.dependent.title}
                    </a>
                  </div>
                )}
              </For>
              <Show when={orderedBlockers().length > 3}>
                <button type="button" class="it-more" onClick={() => setBlockersOpen(!blockersOpen())}>
                  {blockersOpen() ? t.fewerDependencies : t.moreDependencies({ count: orderedBlockers().length - 3 })}
                </button>
              </Show>
            </section>
          </Show>

          <Show when={item().description}>
            {(description) => (
              <section class="it-sec" aria-label={t.description}>
                <h3 class="it-sh">
                  {t.description}
                  <Show when={canEditShown()}>
                    <span class="it-sh-act">{editTrigger(t.editDescription)}</span>
                  </Show>
                </h3>
                <Prose markdown={description()} />
              </section>
            )}
          </Show>

          <Show when={!isEvent() && (canEditItem() || props.detail.checklist.length > 0)}>
            <TaskChecklistSection
              spaceId={spaceId}
              itemId={item().id}
              entries={props.detail.checklist}
              canWrite={canEditItem()}
              onChanged={reconcileAfterWrite}
            />
          </Show>

          <Show when={isEvent() && canEditItem() && props.mailIntegrationAvailable}>
            <EventInvitations spaceId={spaceId} itemId={item().id} title={item().title} initial={props.detail.invitationContext} />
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

          <Show when={canEditItem() || references().length > 0 || props.detail.links.length > 0}>
            <ItemLinksSection
              spaceId={spaceId}
              itemId={item().id}
              references={references()}
              links={props.detail.links}
              canEdit={canEditItem()}
              onChanged={reconcileAfterWrite}
            />
          </Show>

          <Show when={!isEvent() && (canEditItem() || hasMedia())}>
            <TaskAttachmentsSection
              spaceId={spaceId}
              itemId={item().id}
              attachments={props.detail.attachments}
              canWrite={canEditItem()}
              onChanged={reconcileAfterWrite}
            />
          </Show>

          {/* What it is comes first, then who said and did what: comments, then the history. */}
          <Show when={props.canWrite || comments.page().total > 0}>
            <CommentsSection
              drafts={props.route.commentDrafts}
              spaceId={spaceId}
              itemId={props.detail.commentTarget.itemId}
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

          <Show when={props.route.detail()?.item.id === item().id && (!isEvent() || eventRecord())}>
            <ItemHistorySection spaceId={spaceId} itemId={props.detail.commentTarget.itemId} dateConfig={props.dateConfig} />
          </Show>

          <Show when={!isEvent() || eventRecord()}>
            <section class="it-sec it-secondary" aria-label={isEvent() ? t.moreAboutEvent : t.moreAboutTask}>
              <Disclosure title={isEvent() ? t.moreAboutEvent : t.moreAboutTask}>
                <Facts
                  items={[
                    { label: t.created, value: dates.formatDateTime(item().createdAt, props.dateConfig) },
                    { label: t.updated, value: dates.formatDateTime(item().updatedAt, props.dateConfig) },
                    { label: "ID", value: item().id, mono: true, copy: item().id },
                  ]}
                />
              </Disclosure>
            </section>
          </Show>
          <Show when={(!isEvent() || eventRecord()) && props.route.access()}>
            {(access) => (
              <section class="it-sec it-secondary" aria-label={t.accessTitle}>
                <h3 class="it-sh">{t.accessTitle}</h3>
                <p class="it-quiet">{t.accessWholeSpace}</p>
                <Show when={access().state !== "error"} fallback={<Failed text={t.loadAccessFailed} onRetry={access().retry} />}>
                  <Show when={access().state === "ready"} fallback={<Loading rows={3} lines={1} />}>
                    <For each={accessMemberEntries(access().members, { currentUserId: props.currentUserId, locale: locale() })}>
                      {(entry) =>
                        entry.kind === "person" ? (
                          <Row avatar={{ name: entry.name, image: entry.src ?? undefined }} lines={[entry.name, entry.role]} />
                        ) : (
                          <Row
                            icon={entry.kind === "group" ? "users" : entry.kind === "service" ? "robot" : "world"}
                            lines={[entry.name, entry.role]}
                          />
                        )
                      }
                    </For>
                  </Show>
                </Show>
              </section>
            )}
          </Show>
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
