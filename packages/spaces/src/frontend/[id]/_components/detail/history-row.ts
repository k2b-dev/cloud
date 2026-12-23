import type { z } from "zod";
import type { SpaceActivityRowSchema } from "@/contracts";
import { avatarOf } from "../../../overview-rows";
import type { SpaceItemHistoryPage } from "../workspace/workspace-types";

type Actor = { kind: string; id: string | null; displayName: string; avatarHash: string | null };

/** A history row as the page holds it: with the face of the person who did it, unless their work acted for them. */
export const historyRow = (row: z.infer<typeof SpaceActivityRowSchema>, actor: Actor): SpaceItemHistoryPage["rows"][number] => {
  if (row.origin || actor.kind !== "user") return row;
  const image = avatarOf(actor);
  return { ...row, person: image ? { name: actor.displayName, image } : { name: actor.displayName } };
};
