import type { CapabilityCaller } from "@k2b/cloud/capabilities/server";
import type { AccessSubject, RequestAuthority } from "@k2b/cloud/server";
import { assigneeNames, list, type SpaceActivityEvent, type SpaceActivityIdentity } from "./activity";
import { presentActivityOrigins } from "./activity-origins";
import { itemActivityRow } from "./activity-timeline";

export type ItemHistoryEntry = { event: Omit<SpaceActivityEvent, "changes">; row: ReturnType<typeof itemActivityRow> };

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
  });
  const [origins, names] = await Promise.all([
    presentActivityOrigins(page.items, params.authority, params.caller, locale),
    assigneeNames(page.items),
  ]);
  const assigneeId = subject.type === "user" ? subject.userId : subject.serviceAccountId;
  const viewer: SpaceActivityIdentity = { kind: subject.type === "user" ? "user" : "service_account", id: assigneeId };
  return {
    entries: page.items.map(({ changes, ...event }) => ({
      event,
      row: itemActivityRow({ ...event, changes }, { names, viewer, assigneeId, locale, timeZone, origin: origins.get(event.id) }),
    })),
    nextCursor: page.nextCursor,
  };
};
