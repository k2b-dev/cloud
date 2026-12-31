import { apiClient } from "@/api/client";
import { type Repetition, seenSeries } from "@/presentation/recurrence";
import { readResponseError, readSaveError } from "../../../lib/response";
import type { RecurringScope } from "../calendar/RecurringScope";

/** `seen`: how the series repeated when the person chose one of its events. */
type Target = { itemId: string } | { seriesId: string; recurrenceId: string | null; scope: RecurringScope; seen: Repetition | undefined };

/**
 * Deletes one item, or of a series what the person chose: one event, that one and the following ones, or all of it.
 * `all` says that nothing of the item or the series is left, and `unknown` that the server has no such item or event.
 */
export const deleteEvents = async (
  spaceId: string,
  target: Target,
  say: { failed: string; changed: string },
  init?: RequestInit,
): Promise<"some" | "all" | "unknown"> => {
  if ("seriesId" in target && target.scope !== "series" && target.recurrenceId) {
    const response = await apiClient[":id"].items[":itemId"].recurrence.remove.$post(
      {
        param: { id: spaceId, itemId: target.seriesId },
        json: {
          recurrenceId: target.recurrenceId,
          scope: target.scope === "future" ? "following" : "this",
          expectedRecurrence: seenSeries(target.seen),
        },
      },
      { init },
    );
    if (response.ok) return (await response.json()).seriesDeleted ? "all" : "some";
    if (response.status === 404) return "unknown";
    throw await readSaveError(response, { changed: { RECURRENCE_CONFLICT: say.changed }, failed: say.failed });
  }
  if ("seriesId" in target && target.scope !== "series") throw new Error(say.failed);
  const itemId = "seriesId" in target ? target.seriesId : target.itemId;
  const response = await apiClient[":id"].items[":itemId"].$delete({ param: { id: spaceId, itemId } }, { init });
  if (response.ok) return "all";
  if (response.status === 404) return "unknown";
  throw new Error(await readResponseError(response, say.failed));
};
