import type { RequestAuthority } from "@k2b/cloud/server";
import type { sql } from "bun";
import { actingAccount } from "./access-control";

/** Stores the account that acted by its kind and id. Whoever reads the history gets the name in their own language. */
export const recordBaseActivity = async (
  db: typeof sql,
  input: { baseId: string; authority?: RequestAuthority; requestId?: string; kind: string; data: Record<string, unknown>; at?: Date },
): Promise<void> => {
  const actor = input.authority ? actingAccount(input.authority) : null;
  await db`INSERT INTO pulse.base_activity(base_id,kind,actor,request_id,data,at)
    VALUES(${input.baseId}::uuid,${input.kind},(${JSON.stringify(actor)}::jsonb #>> '{}')::jsonb,
      ${input.requestId ?? null},(${JSON.stringify(input.data)}::jsonb #>> '{}')::jsonb,coalesce(${input.at ?? null}::timestamptz,now()))`;
};
