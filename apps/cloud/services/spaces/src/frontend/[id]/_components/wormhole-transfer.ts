import { i18n } from "@k2b/stdlib";
import type { ShowToast } from "@k2b/ui/v2";
import { apiClient } from "@/api/client";
import type { SpaceItem, WormholeTransferResult } from "@/contracts";
import { readResponseError } from "../../lib/response";
import { spaceMessages } from "../messages";
import type { ClaimFields } from "./shared/claim/claim";

export const canTransferThroughWormhole = (item: SpaceItem) => !item.recurrence && !item.recurringEventId;

/** The transfer ends the item's claim, so it carries the claim fields `resolveTransferClaim` settled. */
export const transferThroughWormhole = async (params: {
  sourceSpaceId: string;
  itemId: string;
  wormholeId: string;
  claim: ClaimFields;
  signal?: AbortSignal;
  locale?: string;
}): Promise<WormholeTransferResult> => {
  const { t } = spaceMessages.resolve(params.locale ? [params.locale] : []);
  const response = await apiClient[":id"].items[":itemId"].wormholes[":wormholeId"].$post(
    {
      param: {
        id: params.sourceSpaceId,
        itemId: params.itemId,
        wormholeId: params.wormholeId,
      },
      json: params.claim,
    },
    { init: { signal: params.signal } },
  );
  if (!response.ok) throw new Error(await readResponseError(response, t.wormholeMoveFailed));
  return response.json();
};

/** Confirms the move in the page's toast, with a link to the item in the space it went to. */
export const showWormholeTransferToast = (result: WormholeTransferResult, notify: ShowToast, requestedLocale?: string) => {
  const { locale, t } = spaceMessages.resolve(requestedLocale ? [requestedLocale] : []);
  const removed: string[] = [];
  if (result.removedTagCount > 0) {
    removed.push(t.removedTags({ count: result.removedTagCount }));
  }
  if (result.removedAssigneeCount > 0) {
    removed.push(t.removedAssignees({ count: result.removedAssigneeCount }));
  }
  if (result.removedDependencyCount > 0) {
    removed.push(t.removedDependencies({ count: result.removedDependencyCount }));
  }

  const query = new URLSearchParams({ view: "kanban", item: result.item.id });
  const cleanup = removed.length > 0 ? t.wormholeCleanup({ removed: i18n.formatList(removed, locale) }) : "";
  notify(`${t.wormholeMoved({ space: result.destination.spaceName, column: result.destination.columnName })}${cleanup}`, {
    status: "ok",
    action: { label: t.openDestination, href: `/app/spaces/${result.destination.spaceId}?${query.toString()}` },
  });
};
