import type { CapabilityCaller } from "@k2b/cloud/capabilities/server";
import type { AccessSubject, RequestAuthority } from "@k2b/cloud/server";
import { assigneeNames, list, type SpaceActivityEvent } from "./activity";
import { presentActivityOrigins } from "./activity-origins";
import { itemActivityRow } from "./activity-timeline";
import { accountOf } from "./people";
import { type IdleClaim, readIdleClaim } from "./task-work";

export type ItemHistoryEntry = { event: Omit<SpaceActivityEvent, "changes">; row: ReturnType<typeof itemActivityRow> };

/** The entry that took the task for this claim. Whoever claimed it later replaced the claim, so nothing newer matches. */
const recordsClaim = (event: SpaceActivityEvent, { claim }: IdleClaim) =>
  event.action === "task.claimed" && event.actor.id === claim.actor.id && Date.parse(event.createdAt) >= Date.parse(claim.claimedAt);

/** One page of what happened to an item, worded for its reader; the newest change first. */
export const readItemHistory = async (params: {
  subject: AccessSubject;
  /** The Space the reader opened the item in, checked by the caller. */
  spaceId: string;
  itemId: string;
  cursor?: string;
  limit: number;
  authority: RequestAuthority | null;
  caller: CapabilityCaller;
  locale: string;
  timeZone: string;
}): Promise<{ entries: ItemHistoryEntry[]; nextCursor: string | null }> => {
  const { subject, locale, timeZone } = params;
  const page = await list({
    subject,
    spaceId: params.spaceId,
    itemId: params.itemId,
    cursor: params.cursor,
    limit: params.limit,
    changes: true,
    locale,
  });
  const [origins, names, idle] = await Promise.all([
    presentActivityOrigins(page.items, params.authority, params.caller, locale),
    assigneeNames(page.items, locale),
    readIdleClaim(params.itemId),
  ]);
  // "You" is what the person did by hand or the account itself; a program of the person appears with its name.
  const viewer = accountOf(subject);
  return {
    entries: page.items.map(({ changes, ...event }) => ({
      event,
      row: itemActivityRow(
        { ...event, changes },
        {
          names,
          viewer,
          assigneeId: viewer.id,
          locale,
          timeZone,
          origin: origins.get(event.id),
          ...(idle && recordsClaim(event, idle) ? { idle } : {}),
        },
      ),
    })),
    nextCursor: page.nextCursor,
  };
};
