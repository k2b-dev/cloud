import type { SpaceColumn, SpaceItem } from "@/contracts";

/*
 * What a row of a Space's list says about an item, without drawing it: the row itself is port markup (ItemRow.port.tsx,
 * spaces-v2-mockup v6 frame "list"); the table, the open item and the settings of statuses say the same.
 */

export const formatEstimate = (minutes: number) => {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder === 0 ? `${hours} h` : `${hours} h ${remainder} min`;
};

/** A status's colour; a done status without its own is green, as on the board, an open one stays untinted. */
export const statusColor = (column: Pick<SpaceColumn, "color" | "isDone">) => column.color ?? (column.isDone ? "#10b981" : undefined);

/**
 * The people of an item as its row and its card show them: whoever works on it first, then the other assignees. The
 * holder stands once; an assignee is the holder only with the same kind and ID, so a service account and a person that
 * share an ID stay two people. `userId` is set for people only, whose avatar is a picture of their own.
 */
export const itemFaces = (item: SpaceItem) => {
  const claim = item.claim;
  return [
    ...(claim
      ? [{ name: claim.displayName, userId: claim.actor.kind === "user" ? claim.actor.id : null, avatarHash: claim.avatarHash }]
      : []),
    ...(item.assignees ?? [])
      .filter((assignee) => !(claim?.actor.kind === assignee.kind && claim.actor.id === assignee.id))
      .map((assignee) => ({
        name: assignee.displayName,
        userId: assignee.kind === "user" ? assignee.id : null,
        avatarHash: assignee.avatarHash,
      })),
  ];
};

/** The people of an item as the row names them, in `itemFaces`' order; the holder as "… is on it" with `onIt`. */
export const itemPeople = (item: SpaceItem, onIt?: (values: { name: string }) => string) =>
  itemFaces(item).map((face, index) => (index === 0 && item.claim && onIt ? onIt({ name: face.name }) : face.name));
