import { apiClient } from "@/api/client";
import { readResponseError } from "../../../lib/response";
import type { RecurringScope } from "../calendar/RecurringScope";

type Target = { itemId: string } | { seriesId: string; recurrenceId: string | null; scope: RecurringScope };

/**
 * Deletes one item, or of a series what the person chose: one event, that one and the following ones, or all of it.
 * `all` says that nothing of the item or the series is left, and `unknown` that the server has no such item or event.
 */
export const deleteEvents = async (
  spaceId: string,
  target: Target,
  failure: string,
  init?: RequestInit,
): Promise<"some" | "all" | "unknown"> => {
  if ("seriesId" in target && target.scope !== "series" && target.recurrenceId) {
    const response = await apiClient[":id"].items[":itemId"].recurrence.remove.$post(
      {
        param: { id: spaceId, itemId: target.seriesId },
        json: { recurrenceId: target.recurrenceId, scope: target.scope === "future" ? "following" : "this" },
      },
      { init },
    );
    if (response.ok) return (await response.json()).seriesDeleted ? "all" : "some";
    if (response.status === 404) return "unknown";
    throw new Error(await readResponseError(response, failure));
  }
  if ("seriesId" in target && target.scope !== "series") throw new Error(failure);
  const itemId = "seriesId" in target ? target.seriesId : target.itemId;
  const response = await apiClient[":id"].items[":itemId"].$delete({ param: { id: spaceId, itemId } }, { init });
  if (response.ok) return "all";
  if (response.status === 404) return "unknown";
  throw new Error(await readResponseError(response, failure));
};
