import { z } from "zod";
import { type BaseStore, GridsDbError, type Statement } from "./store";

/** Monotone per-job admission fence, also checked inside the eventual SQLite mutation. */
export type DestructionFence = { id: string; fence: number };
const keyOf = ({ id, fence }: DestructionFence) => {
  if (!z.uuid().safeParse(id).success || !Number.isSafeInteger(fence) || fence < 1)
    throw new GridsDbError("invalid destruction fence", "range");
  return `destruction:${id.toLowerCase()}`;
};

/** A delayed old claim can never lower a cancellation or replacement fence. No content is stored here. */
export async function advanceDestructionFence(store: BaseStore, fence: DestructionFence): Promise<void> {
  await store.transaction([
    {
      sql: "INSERT INTO grids_meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(value AS INTEGER)<CAST(excluded.value AS INTEGER)",
      params: [keyOf(fence), String(fence.fence)],
    },
  ]);
}

/** The NOT NULL constraint aborts the entire write if cancellation or a newer claim won first. */
export function destructionFenceGuard(fence: DestructionFence): Statement {
  return {
    sql: "INSERT INTO grids_meta(key,value) SELECT NULL,'stale destruction claim' WHERE NOT EXISTS (SELECT 1 FROM grids_meta WHERE key=? AND value=?)",
    params: [keyOf(fence), String(fence.fence)],
  };
}
