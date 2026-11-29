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
 * The people of an item as the row names them: whoever works on it first (as "… is on it" with `onIt`), then the other
 * assignees.
 */
export const itemPeople = (item: SpaceItem, onIt?: (values: { name: string }) => string) => [
  ...(item.claim ? [onIt ? onIt({ name: item.claim.displayName }) : item.claim.displayName] : []),
  ...(item.assignees ?? []).filter((assignee) => assignee.id !== item.claim?.actor.id).map((assignee) => assignee.displayName),
];
