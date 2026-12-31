import type { DateContext } from "@k2b/stdlib";
import { apiClient } from "@/api/client";
import type { CreateItem, SpaceColumn, SpaceItem, SpaceTag, UpdateItem } from "@/contracts";
import { type Repetition, seenSeries } from "@/presentation/recurrence";
import { openDialog } from "../../../lib/open-dialog";
import { ChangedMeanwhileError, readCreateError, readSaveError } from "../../../lib/response";
import { spaceMessages } from "../../messages";
import { type ClaimFields, resolveAssigneeClaim, resolveCompletionClaim } from "./claim/claim";
import { createOnce } from "./create-once";
import ItemForm, { type ItemFormData } from "./ItemForm";
import type { SpaceSign } from "./item-form/types";
import { snapshotOf } from "./leaving";

type EditItemParams = {
  space: SpaceSign;
  item: SpaceItem;
  columns: SpaceColumn[];
  tags: SpaceTag[];
  dateConfig?: DateContext;
  /** The signed-in person, who may remove the person working on the task; see `resolveAssigneeClaim`. */
  currentUserId: string;
  /**
   * One generated event of a series, edited on its own: the form saves it as a stored override of that event (the
   * series and the start it replaces), as the calendar's "This occurrence" does; the series stays as it is. `seen` is how
   * the series repeated when the person chose the event.
   */
  occurrence?: { seriesItemId: string; recurrenceId: string; seen: Repetition };
};

/** What a form creates. An event that a series is changed at says which one it is. */
export type NewItem = ItemFormData & Pick<CreateItem, "recurringEventId" | "recurrenceId" | "expectedRecurrence">;

/** Creates one item in the given Space; a refusal throws the server's reason, or `failure` when it gives none. */
export const createSpaceItem = async (
  spaceId: string,
  data: NewItem & { requestKey: string },
  failure: string,
  signal?: AbortSignal,
): Promise<SpaceItem> => {
  const res = await apiClient[":id"].items.$post(
    {
      param: { id: spaceId },
      json: {
        ...data,
        location: data.location ?? undefined,
        url: data.url ?? undefined,
        priority: data.priority ?? undefined,
        recurrence: data.recurrence ?? undefined,
        estimatedDurationMinutes: data.estimatedDurationMinutes ?? undefined,
      },
    },
    { init: { signal: signal } },
  );
  if (!res.ok) throw await readCreateError(res, failure);
  return res.json();
};

/** Saves what the person changed in the form of an existing item; without a change there is nothing to send. */
export const saveItemFormData = async (params: {
  spaceId: string;
  itemId: string;
  changes: UpdateItem;
  claim?: ClaimFields;
  locale?: string;
  signal?: AbortSignal;
}): Promise<void> => {
  if (Object.keys(params.changes).length === 0) return;
  const { t } = spaceMessages.resolve(params.locale ? [params.locale] : []);
  const res = await apiClient[":id"].items[":itemId"].$patch(
    { param: { id: params.spaceId, itemId: params.itemId }, json: { ...params.changes, ...params.claim } },
    { init: { signal: params.signal } },
  );
  if (res.ok) return;
  const changed = {
    TITLE_CONFLICT: t.titleChanged,
    DESCRIPTION_CONFLICT: t.descriptionChanged,
    RECURRENCE_CONFLICT: t.repetitionChanged,
  };
  throw await readSaveError(res, { changed, failed: t.itemUpdateFailed });
};

/**
 * Opens the edit dialog and saves from it. The dialog stays open until the save answers, so a failure shows in it with
 * the input still there; it resolves with the saved values, or `null` when the user cancels.
 */
export const openEditItemDialog = async (params: EditItemParams): Promise<ItemFormData | null> => {
  const locale = params.dateConfig?.locale;
  const { t } = spaceMessages.resolve(locale ? [locale] : []);
  // The page may show the item from a store that a live change writes into. What the person changed is measured against
  // the item as it was when the form opened; only the claim and the completion are asked about as they are by now.
  const opened = snapshotOf(params.item);
  const createOverride = createOnce(params.space.id, t);
  let claim: ClaimFields = {};
  return (
    (await openDialog<ItemFormData | null>(locale ?? (document.documentElement.lang || "en"), (close) => (
      <ItemForm
        space={params.space}
        item={opened}
        single={Boolean(params.occurrence)}
        columns={params.columns}
        tags={params.tags}
        beforeSubmit={async (data) => {
          // A status that completes or reopens the task, and removing the person who works on it, ask as in the details;
          // declining keeps the dialog open. One answer covers both.
          const completed = params.columns.find((column) => column.id === data.columnId)?.isDone ?? false;
          const nextClaim =
            data.columnId !== opened.columnId && completed !== Boolean(params.item.completedAt)
              ? await resolveCompletionClaim(params.item.claim, params.currentUserId, completed, t)
              : data.assigneeIds
                ? await resolveAssigneeClaim(params.item.claim, params.currentUserId, opened.assignees ?? [], data.assigneeIds, t)
                : {};
          if (!nextClaim) return false;
          claim = nextClaim;
          return true;
        }}
        onSubmit={async (data, signal, changes) => {
          if (params.occurrence) {
            const { seriesItemId: recurringEventId, recurrenceId, seen } = params.occurrence;
            await createOverride(
              {
                ...data,
                // unchanged people stay the series' people: the form sends them only when they change
                assigneeIds: data.assigneeIds ?? (opened.assignees ?? []).map((assignee) => assignee.id),
                // an override repeats nothing of its own
                recurrence: undefined,
                recurringEventId,
                recurrenceId,
                expectedRecurrence: seenSeries(seen),
              },
              t.itemUpdateFailed,
              signal,
            ).catch((error: unknown) => {
              // The form shows one event, so it has no other repetition to offer.
              throw error instanceof ChangedMeanwhileError ? new Error(t.repetitionChanged) : error;
            });
          } else await saveItemFormData({ spaceId: params.space.id, itemId: params.item.id, changes, claim, locale, signal });
          close(data);
        }}
        onCancel={() => close(null)}
        dateConfig={params.dateConfig}
      />
    ))) ?? null
  );
};
