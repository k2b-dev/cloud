import type { DateContext } from "@k2b/stdlib";
import { apiClient } from "@/api/client";
import {
  type EstimateSuggestionResult,
  EstimateSuggestionResultSchema,
  type SpaceColumn,
  type SpaceItem,
  type SpaceTag,
} from "@/contracts";
import { openDialog } from "../../../lib/open-dialog";
import { readResponseError } from "../../../lib/response";
import { spaceMessages } from "../../messages";
import { type ClaimFields, resolveAssigneeClaim } from "./claim/claim";
import ItemForm, { type ItemFormData } from "./ItemForm";

type EditItemParams = {
  spaceId: string;
  item: SpaceItem;
  columns: SpaceColumn[];
  tags: SpaceTag[];
  dateConfig?: DateContext;
  /** The signed-in person, who may remove the person working on the task; see `resolveAssigneeClaim`. */
  currentUserId: string;
  /** Offers the assistant's estimate in the form; only for tasks of people who may use the assistant. */
  estimateSuggestion?: boolean;
  /**
   * One generated event of a series, edited on its own: the form saves it as a stored override of that event (the
   * series and the start it replaces), as the calendar's "This occurrence" does; the series stays as it is.
   */
  occurrence?: { seriesItemId: string; recurrenceId: string };
};

/** Creates one item in the given Space; a refusal throws the server's reason, or `failure` when it gives none. */
export const createSpaceItem = async (spaceId: string, data: ItemFormData, failure: string, signal?: AbortSignal): Promise<SpaceItem> => {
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
  if (!res.ok) throw new Error(await readResponseError(res, failure));
  return res.json();
};

/** The assistant's estimate for a task; the server checks write access and charges the person's allowance once per task text. */
export const loadEstimateSuggestion = async (spaceId: string, itemId: string, signal: AbortSignal): Promise<EstimateSuggestionResult> => {
  const res = await apiClient[":id"].items[":itemId"]["estimate-suggestion"].$post(
    { param: { id: spaceId, itemId } },
    { init: { signal } },
  );
  if (!res.ok) throw new Error(`Estimate suggestion failed with ${res.status}`);
  return EstimateSuggestionResultSchema.parse(await res.json());
};

export const saveItemFormData = async (params: {
  spaceId: string;
  itemId: string;
  data: ItemFormData;
  claim?: ClaimFields;
  locale?: string;
  signal?: AbortSignal;
}): Promise<void> => {
  const { t } = spaceMessages.resolve(params.locale ? [params.locale] : []);
  const res = await apiClient[":id"].items[":itemId"].$patch(
    {
      param: { id: params.spaceId, itemId: params.itemId },
      json: {
        ...params.data,
        ...(params.data.addAssigneeIds !== undefined || params.data.removeAssigneeIds !== undefined ? { assigneeIds: undefined } : {}),
        description: params.data.description ?? null,
        location: params.data.location ?? null,
        url: params.data.url ?? null,
        priority: params.data.priority ?? null,
        deadline: params.data.deadline ?? null,
        estimatedDurationMinutes: params.data.estimatedDurationMinutes ?? null,
        startsAt: params.data.startsAt ?? null,
        endsAt: params.data.endsAt ?? null,
        ...params.claim,
      },
    },
    { init: { signal: params.signal } },
  );
  if (!res.ok) throw new Error(await readResponseError(res, t.itemUpdateFailed));
};

/** Stores one generated event of a series as its own override: the series' event at `recurrenceId`, now with `data`. */
const saveOccurrenceOverride = async (params: {
  spaceId: string;
  seriesItemId: string;
  recurrenceId: string;
  data: ItemFormData;
  locale?: string;
  signal?: AbortSignal;
}): Promise<void> => {
  const { t } = spaceMessages.resolve(params.locale ? [params.locale] : []);
  const res = await apiClient[":id"].items.$post(
    {
      param: { id: params.spaceId },
      json: {
        ...params.data,
        description: params.data.description ?? undefined,
        location: params.data.location ?? undefined,
        url: params.data.url ?? undefined,
        priority: params.data.priority ?? undefined,
        estimatedDurationMinutes: params.data.estimatedDurationMinutes ?? undefined,
        // an override repeats nothing of its own
        recurrence: undefined,
        recurringEventId: params.seriesItemId,
        recurrenceId: params.recurrenceId,
      },
    },
    { init: { signal: params.signal } },
  );
  if (!res.ok) throw new Error(await readResponseError(res, t.itemUpdateFailed));
};

/**
 * Opens the edit dialog and saves from it. The dialog stays open until the save answers, so a failure shows in it with
 * the input still there; it resolves with the saved values, or `null` when the user cancels.
 */
export const openEditItemDialog = async (params: EditItemParams): Promise<ItemFormData | null> => {
  const locale = params.dateConfig?.locale;
  const { t } = spaceMessages.resolve(locale ? [locale] : []);
  let claim: ClaimFields = {};
  return (
    (await openDialog<ItemFormData | null>(locale ?? (document.documentElement.lang || "en"), (close) => (
      <ItemForm
        spaceId={params.spaceId}
        item={params.item}
        columns={params.columns}
        tags={params.tags}
        beforeSubmit={async (data) => {
          // Removing the person who works on the task asks as in the details; declining keeps the dialog open.
          const nextClaim = data.assigneeIds
            ? await resolveAssigneeClaim(params.item.claim, params.currentUserId, params.item.assignees ?? [], data.assigneeIds, t)
            : {};
          if (!nextClaim) return false;
          claim = nextClaim;
          return true;
        }}
        onSubmit={async (data, signal) => {
          if (params.occurrence)
            await saveOccurrenceOverride({
              spaceId: params.spaceId,
              ...params.occurrence,
              // unchanged people stay the series' people: the form sends them only when they change
              data: { ...data, assigneeIds: data.assigneeIds ?? (params.item.assignees ?? []).map((assignee) => assignee.id) },
              locale,
              signal,
            });
          else await saveItemFormData({ spaceId: params.spaceId, itemId: params.item.id, data, claim, locale, signal });
          close(data);
        }}
        onCancel={() => close(null)}
        submitLabel={t.saveItem}
        title={t.editItem}
        dateConfig={params.dateConfig}
        loadEstimateSuggestion={
          params.estimateSuggestion ? (signal) => loadEstimateSuggestion(params.spaceId, params.item.id, signal) : undefined
        }
      />
    ))) ?? null
  );
};
