import { sql } from "@k2b/cloud";
import { CODE_READ_MODEL_LIST_LIMIT, type CodeReadModelRight } from "@k2b/cloud/contracts";
import { z } from "zod";
import type { CodeContext } from "../access";
import type { CodePolicyRow, CodePolicyValue } from "../policy-contracts";
import type { ReadModelNames } from "./present";
import { readModelList } from "./present";

const instant = z.string().transform((value) => new Date(value).toISOString());
const version = z.object({ id: z.uuid(), number: z.number().int().positive(), at: instant });
const decision = z.object({ version, at: instant, by: z.object({ name: z.string() }).nullable() });
const history = z.object({
  permission: z.object({ operation: z.string(), target: z.object({ type: z.string(), id: z.string().nullable() }).nullable() }),
  introduced: version.nullable(),
  granted: decision.nullable(),
  revoked: decision.nullable(),
  removedIn: version.nullable(),
});

/**
 * One bounded result page, without loading source, bundles or whole historical manifests. The existing
 * (code_id,number) index selects the predecessor; the permission GIN index finds the first matching declaration.
 * File/line changes never create a new right. Future versions and other Codes cannot supply provenance.
 */
export async function readCodeRightHistory(codeId: string, versionId: string, context: CodeContext) {
  const viewer = context.authority.actor;
  const directory = viewer.kind === "user" && viewer.user.roles.includes("user");
  const viewerId = viewer.kind === "user" ? viewer.user.id : null;
  const rows = await sql<{ fact: unknown; total: number }[]>`
    WITH selected AS (
      SELECT id,code_id,number,created_at,manifest FROM code.versions WHERE code_id=${codeId} AND id=${versionId}::uuid
    ), previous AS (
      SELECT v.id,v.number,v.manifest FROM code.versions v,selected s
      WHERE v.code_id=s.code_id AND v.number<s.number ORDER BY v.number DESC LIMIT 1
    ), declarations AS (
      SELECT jsonb_build_object('operation',p->>'operation','target',COALESCE(p->'target','null'::jsonb)) AS permission,
        true AS present,ordinal
      FROM selected s,jsonb_array_elements(COALESCE(s.manifest->'permissions','[]'::jsonb)) WITH ORDINALITY p(p,ordinal)
      UNION ALL
      SELECT jsonb_build_object('operation',p->>'operation','target',COALESCE(p->'target','null'::jsonb)),false,ordinal
      FROM previous v,jsonb_array_elements(COALESCE(v.manifest->'permissions','[]'::jsonb)) WITH ORDINALITY p(p,ordinal)
    ), distinct_rights AS (
      SELECT permission,bool_or(present) AS present,min(ordinal) AS ordinal
      FROM declarations GROUP BY permission
    ), page AS (
      SELECT permission,present,count(*) FILTER (WHERE present) OVER()::int AS total
      FROM distinct_rights ORDER BY present DESC,ordinal,permission::text
      LIMIT ${CODE_READ_MODEL_LIST_LIMIT}
    )
    SELECT jsonb_build_object(
      'permission',p.permission,
      'introduced',(SELECT jsonb_build_object('id',v.id,'number',v.number,'at',v.created_at)
        FROM code.versions v WHERE v.code_id=s.code_id AND v.number<=s.number
          AND v.manifest->'permissions' @> jsonb_build_array(p.permission)
        ORDER BY v.number LIMIT 1),
      'granted',CASE WHEN d.approved THEN jsonb_build_object(
        'version',jsonb_build_object('id',e.id,'number',e.number,'at',e.created_at),'at',d.decided_at,
        'by',CASE WHEN (${directory} OR d.decided_by=${viewerId}::uuid) AND u.id IS NOT NULL
          THEN jsonb_build_object('name',COALESCE(NULLIF(trim(u.display_name),''),u.uid)) ELSE NULL END) ELSE NULL END,
      'revoked',CASE WHEN r.version_id IS NOT NULL THEN jsonb_build_object(
        'version',jsonb_build_object('id',e.id,'number',e.number,'at',e.created_at),'at',r.revoked_at,
        'by',CASE WHEN (${directory} OR r.revoked_by=${viewerId}::uuid) AND ru.id IS NOT NULL
          THEN jsonb_build_object('name',COALESCE(NULLIF(trim(ru.display_name),''),ru.uid)) ELSE NULL END) ELSE NULL END,
      'removedIn',CASE WHEN NOT p.present THEN jsonb_build_object('id',s.id,'number',s.number,'at',s.created_at) ELSE NULL END
    ) AS fact,p.total
    FROM page p CROSS JOIN selected s
    JOIN code.versions e ON e.id=CASE WHEN p.present THEN s.id ELSE (SELECT id FROM previous) END
    LEFT JOIN code.version_decisions d ON d.version_id=e.id
    LEFT JOIN code.version_revocations r ON r.version_id=e.id
    LEFT JOIN auth.users u ON u.id=d.decided_by
    LEFT JOIN auth.users ru ON ru.id=r.revoked_by
    ORDER BY p.present DESC,(p.permission->>'operation'),p.permission::text`;
  // Current declarations sort first. Omitted predecessor-only history does not count as more current rights.
  return { items: rows.map((row) => history.parse(row.fact)), more: Math.max(0, (rows[0]?.total ?? 0) - rows.length) };
}

/** Names use the same permission-aware readers as mayDo; no target IDs or directory IDs become labels. */
export function presentCodeRights(
  facts: Awaited<ReturnType<typeof readCodeRightHistory>>,
  names: ReadModelNames,
  policy: Partial<Record<CodePolicyRow, CodePolicyValue>>,
  locale: string,
) {
  return readModelList(
    facts.items.map((fact): CodeReadModelRight => {
      const { operation, target } = fact.permission;
      const action = names.operation(operation);
      const ref = target ?? { type: "app", id: operation.split(".")[0]! };
      const place = names.target(ref);
      return {
        operation,
        title: action.title,
        targetLabel: action.app && place.name !== action.app ? `${action.app} · ${place.name}` : place.name,
        target: place.readable && ref.id !== null ? { type: ref.type, id: ref.id } : null,
        ...(place.unavailable && ref.id !== null
          ? { targetHint: { ref: { type: ref.type, id: ref.id }, text: action.app ? `${action.app} · {name}` : "{name}" } }
          : {}),
        kind: action.kind ?? null,
        introduced: fact.introduced,
        granted: fact.granted,
        revoked: fact.revoked,
        removedIn: fact.removedIn,
        policy: action.policyRow ? (policy[action.policyRow] ?? null) : null,
      };
    }),
    locale,
    facts.more,
  );
}
