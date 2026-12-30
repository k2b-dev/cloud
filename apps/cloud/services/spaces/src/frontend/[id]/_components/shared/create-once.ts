import type { SpaceItem } from "@/contracts";
import { SpentKeyError } from "../../../lib/response";
import { deleteEvents } from "./delete-events";
import { createSpaceItem } from "./editItem";
import type { ItemFormData } from "./item-form/types";

/** One entry that someone wants to create: its request key, and what was sent under it. */
type Attempt = { readonly key: string; readonly sent: ItemFormData[] };

/**
 * Creates entries so that another try never makes a second one. An answer can get lost after the server has saved, and
 * nobody can tell that from a refusal. So everything sent for one entry has the same request key until an answer comes.
 *
 * `entry` names what the person is creating: the same name for every try, also with other fields or from another form.
 */
export const createOnce = (spaceId: string) => {
  const attempts = new Map<string, Attempt>();

  /** What the server created from an earlier try. */
  const earlier = async ({ key, sent }: Attempt, failure: string, signal?: AbortSignal): Promise<SpaceItem | undefined> => {
    let failed: unknown;
    for (const data of sent) {
      try {
        return await createSpaceItem(spaceId, { ...data, requestKey: key }, failure, signal);
      } catch (error) {
        if (!(error instanceof SpentKeyError)) failed = error;
        else if (error.code === "CREATE_RESULT_GONE") return undefined;
      }
    }
    if (failed) throw failed;
  };
  const create = async (entry: string, data: ItemFormData, failure: string, signal?: AbortSignal): Promise<SpaceItem> => {
    const attempt = attempts.get(entry) ?? { key: crypto.randomUUID(), sent: [] };
    attempts.set(entry, attempt);
    const before = [...attempt.sent];
    attempt.sent.push(data);
    try {
      const made = await createSpaceItem(spaceId, { ...data, requestKey: attempt.key }, failure, signal);
      attempts.delete(entry);
      return made;
    } catch (error) {
      if (!(error instanceof SpentKeyError) || before.length === 0) throw error;
      // An earlier try did reach the server, with other fields. The person was told that it failed, so this one replaces it.
      const made = error.code === "IDEMPOTENCY_CONFLICT" ? await earlier({ ...attempt, sent: before }, failure, signal) : undefined;
      if (made) await deleteEvents(spaceId, { itemId: made.id }, failure, { signal });
      attempts.delete(entry);
      return create(entry, data, failure, signal);
    }
  };
  return create;
};
export type CreateOnce = ReturnType<typeof createOnce>;
