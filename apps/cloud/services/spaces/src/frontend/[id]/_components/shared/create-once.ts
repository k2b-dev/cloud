import { apiClient } from "@/api/client";
import type { CreateItem, SpaceItem } from "@/contracts";
import { AlreadyThereError, readCreateError, SpentKeyError } from "../../../lib/response";
import type { useSpaceMessages } from "../../messages";
import type { ItemFormData } from "./item-form/types";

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

/**
 * Creates one entry, however often the person tries. An answer can get lost after the server has saved, and nobody can
 * tell that from a refusal. So make one of these when the person begins to create something, and use it for every try of
 * that, also from another form. Something else they create gets one of its own, even when it looks the same: what counts
 * is what the person does, not what is in the entry.
 *
 * A try with other fields never changes the entry that an earlier one created. It throws an `AlreadyThereError`, and the
 * person opens the entry and changes it there.
 */
export const createOnce = (spaceId: string, t: ReturnType<typeof useSpaceMessages>) => {
  let key = crypto.randomUUID();
  let sent: NewItem[] = [];

  /** What an earlier try created; nothing when that is gone. */
  const earlier = async (tries: readonly NewItem[], failure: string, signal?: AbortSignal): Promise<SpaceItem | undefined> => {
    let failed: unknown;
    for (const data of tries) {
      try {
        return await createSpaceItem(spaceId, { ...data, requestKey: key }, failure, signal);
      } catch (error) {
        if (!(error instanceof SpentKeyError)) failed = error;
        else if (error.code === "CREATE_RESULT_GONE") return undefined;
      }
    }
    if (failed) throw failed;
  };

  return async (data: NewItem, failure: string, signal?: AbortSignal): Promise<SpaceItem> => {
    const tries = sent;
    sent = [...tries, data];
    try {
      return await createSpaceItem(spaceId, { ...data, requestKey: key }, failure, signal);
    } catch (error) {
      if (!(error instanceof SpentKeyError)) throw error;
      const made = error.code === "IDEMPOTENCY_CONFLICT" ? await earlier(tries, failure, signal) : undefined;
      if (made) {
        const { id, title } = made;
        throw new AlreadyThereError(t.createdOnEarlierTry({ title }), { title, href: `/app/spaces/${spaceId}?item=${id}` });
      }
      // Someone deleted it, and the person still wants it.
      [key, sent] = [crypto.randomUUID(), [data]];
      return createSpaceItem(spaceId, { ...data, requestKey: key }, failure, signal);
    }
  };
};
export type CreateOnce = ReturnType<typeof createOnce>;
