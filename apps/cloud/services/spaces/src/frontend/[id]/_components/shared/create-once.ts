import type { SpaceItem } from "@/contracts";
import { AlreadyThereError, SpentKeyError } from "../../../lib/response";
import type { useSpaceMessages } from "../../messages";
import { createSpaceItem } from "./editItem";
import type { ItemFormData } from "./item-form/types";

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
  let sent: ItemFormData[] = [];

  /** What an earlier try created; nothing when that is gone. */
  const earlier = async (tries: readonly ItemFormData[], failure: string, signal?: AbortSignal): Promise<SpaceItem | undefined> => {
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

  return async (data: ItemFormData, failure: string, signal?: AbortSignal): Promise<SpaceItem> => {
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
