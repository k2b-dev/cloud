import { apiClient } from "@/api/client";
import type { SpaceItem, UpdateItem } from "@/contracts";
import { ChangedMeanwhileError, readResponseError, readSaveError, SpentKeyError } from "../../../lib/response";
import type { useSpaceMessages } from "../../messages";
import { createSpaceItem } from "./editItem";
import type { ItemFormData } from "./item-form/types";

/** What can still be changed once the entry is there, with what stands for nothing. */
const EMPTY = {
  title: "",
  columnId: "",
  description: null,
  location: null,
  url: null,
  startsAt: null,
  endsAt: null,
  allDay: false,
  deadline: null,
  estimatedDurationMinutes: null,
  priority: null,
  recurrence: null,
  assigneeIds: [],
  tagIds: [],
} satisfies UpdateItem;
const FIELDS = Object.keys(EMPTY) as (keyof typeof EMPTY)[];
const ONCE = ["references", "checklist", "assignCreator"] as const;

const isNothing = (value: unknown) => !value || (Array.isArray(value) && value.length === 0);
const same = (one: unknown, other: unknown) => (isNothing(one) ? isNothing(other) : JSON.stringify(one) === JSON.stringify(other));
const valuesOf = (item: SpaceItem) => ({
  ...item,
  assigneeIds: item.assignees?.map(({ id }) => id).sort(),
  tagIds: item.tags?.map(({ id }) => id).sort(),
});

/**
 * Creates one entry, however often the person tries. An answer can get lost after the server has saved, and nobody can
 * tell that from a refusal. So make one of these when the person begins to create something, and use it for every try of
 * that, also with other fields or from another form. Something else they create gets one of its own, even when it looks
 * the same: what counts is what the person does, not what is in the entry.
 *
 * A try with other fields changes the entry that an earlier one created. If someone else changed it by then, it stays as
 * it is, and the person hears of it.
 */
export const createOnce = (spaceId: string, t: ReturnType<typeof useSpaceMessages>) => {
  let key = crypto.randomUUID();
  let sent: ItemFormData[] = [];
  /** What later tries may have changed already, when only their answer was lost. */
  let changes: UpdateItem[] = [];

  /** What an earlier try created, and what it had sent. */
  const earlier = async (tries: readonly ItemFormData[], failure: string, signal?: AbortSignal) => {
    let failed: unknown;
    for (const data of tries) {
      try {
        return { made: await createSpaceItem(spaceId, { ...data, requestKey: key }, failure, signal), data };
      } catch (error) {
        if (!(error instanceof SpentKeyError)) failed = error;
        else if (error.code === "CREATE_RESULT_GONE") return undefined;
      }
    }
    if (failed) throw failed;
  };
  /** Makes the entry what the person wants now; nothing when it is gone. */
  const correct = async (
    { made, data }: { made: SpaceItem; data: ItemFormData },
    wanted: ItemFormData,
    failure: string,
    signal?: AbortSignal,
  ): Promise<SpaceItem | undefined> => {
    const param = { id: spaceId, itemId: made.id };
    const response = await apiClient[":id"].items[":itemId"].$get({ param }, { init: { signal } });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(await readResponseError(response, failure));
    const item: SpaceItem = await response.json();
    const [now, then] = [valuesOf(item), valuesOf(made)];
    const isMine = FIELDS.every((field) => [then, ...changes].some((known) => field in known && same(known[field], now[field])));
    const taken = () => new Error(t.createdOnEarlierTry({ title: item.title }));
    if (!isMine || ONCE.some((field) => !same(data[field], wanted[field]))) throw taken();
    const known: readonly UpdateItem[] = [data, ...changes];
    const isOther = (field: keyof typeof EMPTY) =>
      known.some((values) => (values === data || field in values) && !same(values[field], wanted[field]));
    const change: UpdateItem = Object.fromEntries(
      FIELDS.filter(isOther).map((field) => {
        const value = wanted[field] ?? EMPTY[field];
        return [field, Array.isArray(value) ? [...value].sort() : value];
      }),
    );
    if (Object.keys(change).length === 0) return item;
    changes.push(change);
    const saved = await apiClient[":id"].items[":itemId"].$patch(
      {
        param,
        json: {
          ...change,
          ...("title" in change && { expectedTitle: item.title }),
          ...("description" in change && { expectedDescription: item.description }),
          ...("recurrence" in change && { expectedRecurrence: item.recurrence }),
        },
      },
      { init: { signal } },
    );
    if (saved.ok) return saved.json();
    if (saved.status === 404) return undefined;
    const said = t.createdOnEarlierTry({ title: item.title });
    const refusal = await readSaveError(saved, {
      changed: { TITLE_CONFLICT: said, DESCRIPTION_CONFLICT: said, RECURRENCE_CONFLICT: said },
      failed: failure,
    });
    if (refusal instanceof ChangedMeanwhileError) changes.pop();
    throw refusal;
  };

  return async (data: ItemFormData, failure: string, signal?: AbortSignal): Promise<SpaceItem> => {
    const tries = sent;
    sent = [...tries, data];
    try {
      const made = await createSpaceItem(spaceId, { ...data, requestKey: key }, failure, signal);
      // These fields were sent before, and a later try can have changed the entry since.
      return (changes.length > 0 && (await correct({ made, data }, data, failure, signal))) || made;
    } catch (error) {
      if (!(error instanceof SpentKeyError)) throw error;
      const made = error.code === "IDEMPOTENCY_CONFLICT" ? await earlier(tries, failure, signal) : undefined;
      const corrected = made && (await correct(made, data, failure, signal));
      if (corrected) return corrected;
      // Someone deleted it, and the person still wants it.
      [key, sent, changes] = [crypto.randomUUID(), [data], []];
      return createSpaceItem(spaceId, { ...data, requestKey: key }, failure, signal);
    }
  };
};
export type CreateOnce = ReturnType<typeof createOnce>;
