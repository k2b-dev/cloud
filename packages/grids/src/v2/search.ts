import { sql } from "@k2b/cloud";
import {
  type CapabilityExecutionContext,
  type CloudResourceView,
  UniversalSearchDataSchema,
  type UniversalSearchInput,
  UniversalSearchInputSchema,
} from "@k2b/cloud/contracts";
import { ok } from "@k2b/stdlib";
import { v2Paths } from "../frontend/v2/paths";
import { type BaseCaller, basePrincipalCondition, scopeCap, V2_BASE_RESOURCE } from "./access";

const REF_TYPE = "grids.base";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Readable bases whose name contains the query, most recently changed first: Cloud's global search finds bases
 * through it, and describes the bases a person searched for before (`refs`). Refs of other types, such as bases of
 * the old Grids, are left out like gone bases. A resource-bound key finds only its own base.
 */
export const searchBases = async (
  caller: Pick<BaseCaller, "actor" | "accessSubject">,
  input: UniversalSearchInput,
): Promise<CloudResourceView[]> => {
  if (scopeCap(caller.actor) === "none") return [];
  let ids = input.refs ? input.refs.filter((ref) => ref.type === REF_TYPE && UUID.test(ref.id)).map((ref) => ref.id) : null;
  const account = caller.actor.kind === "service_account" ? caller.actor.serviceAccount : null;
  if (account?.kind === "resource_bound") {
    const own =
      account.appId === V2_BASE_RESOURCE.appId && account.resourceType === V2_BASE_RESOURCE.resourceType ? account.resourceId : null;
    ids = own && (!ids || ids.includes(own)) ? [own] : [];
  }
  if (ids?.length === 0) return [];
  const query = ids ? "" : input.query.trim();
  const rows = await sql<{ id: string; name: string; icon: string }[]>`
    SELECT b.id, b.name, b.icon FROM grids.bases b
    WHERE b.deleted_at IS NULL
      AND (${ids === null} OR b.id = ANY(${sql.array(ids ?? [], "uuid")}))
      AND (${query} = '' OR strpos(lower(b.name), lower(${query})) > 0)
      AND EXISTS (
        SELECT 1 FROM grids.base_access ba JOIN auth.access a ON a.id = ba.access_id
        WHERE ba.base_id = b.id AND ${basePrincipalCondition(caller.accessSubject)} AND a.permission IN ('read', 'write', 'admin')
      )
    ORDER BY b.updated_at DESC, b.id
    LIMIT ${ids ? ids.length : input.limit}`;
  return rows.map((row) => ({
    ref: { type: REF_TYPE, id: row.id },
    tag: "grid",
    title: row.name,
    icon: `ti ti-${row.icon}`,
    priority: 7,
    links: [{ rel: "open" as const, href: v2Paths.base(row.id) }],
  }));
};

export const v2SearchQueries = {
  "base.search": {
    title: "Search Grids bases",
    description: "Find a readable Grids base by name. Returned grids.base refs work with base.read and the record queries.",
    input: UniversalSearchInputSchema,
    data: UniversalSearchDataSchema,
    // The old Grids used this ID for its own bases; approvals given for that meaning do not carry over.
    revision: 2,
    openWorld: false,
    universalSearch: { lookup: true, tags: [{ tag: "grid", title: "Grids", description: "Show Grids bases only.", aliases: ["grids"] }] },
    run: async (input: UniversalSearchInput, context: CapabilityExecutionContext) =>
      ok({ data: await searchBases({ actor: context.actor, accessSubject: context.accessSubject }, input) }),
  },
} as const;
