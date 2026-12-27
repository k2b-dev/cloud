import { sql } from "@k2b/cloud";
import type { RequestActor } from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import type { Area, BaseKind } from "../contracts";
export type Binding = {
  id: string;
  lifecycle: "active" | "provisioning" | "retired" | "archived" | "deleted";
  area: Area;
  kind: BaseKind;
  identity_id: string;
  identity_name: string;
  root: string;
  path: string;
  uid_number: number | null;
  gid_number: number | null;
};
export type NewBinding = Omit<Binding, "id" | "lifecycle">;
export type BindingInspection = { bindings: Binding[]; pending: boolean; retired: boolean };
/**
 * A storage that was retired and created again leaves its old row behind: `superseded_at` is set, and the row keeps its
 * history, versions and shares under its id. Only `byId`, `byIds` and `retiredHere` still see it; every other reader
 * asks for the one current claim of an account, a name or a path.
 */
export const bindings = {
  /** Read-only inspection facts for a bounded set of search bases, including conflicting bindings. */
  async inspectMany(candidates: NewBinding[]): Promise<Map<string, BindingInspection>> {
    if (!candidates.length) return new Map();
    const rows = await sql<(BindingInspection & { key: string })[]>`
      SELECT c.area || ':' || c.kind || ':' || c.identity_id AS key,
        COALESCE((SELECT jsonb_agg(to_jsonb(b)) FROM filesv2.bases b
          WHERE b.superseded_at IS NULL AND ((b.root = c.root AND b.path = c.path)
            OR (b.area = c.area AND b.kind = c.kind AND b.identity_id = c.identity_id))), '[]'::jsonb) AS bindings,
        EXISTS(SELECT 1 FROM filesv2.operations o WHERE o.root = c.root AND o.source = c.path AND o.state = 'pending') AS pending,
        EXISTS(SELECT 1 FROM filesv2.operations o WHERE o.root = c.root AND o.source = c.path
          AND ((o.action = 'archive' AND o.state IN ('complete', 'deleted'))
            OR (o.action = 'delete' AND o.state = 'complete' AND o.snapshot->>'directory' = 'true'))) AS retired
      FROM jsonb_to_recordset(${JSON.stringify(candidates)}::text::jsonb)
        AS c(area text, kind text, identity_id uuid, root text, path text)
    `;
    return new Map(rows.map(({ key, ...inspection }) => [key, inspection]));
  },
  async find(candidate: NewBinding): Promise<Binding[]> {
    return sql<
      Binding[]
    >`SELECT id,lifecycle,area,kind,identity_id,identity_name,root,path,uid_number::double precision AS uid_number,gid_number::double precision AS gid_number FROM filesv2.bases WHERE superseded_at IS NULL AND ((root=${candidate.root} AND path=${candidate.path})
      OR (area=${candidate.area} AND kind=${candidate.kind} AND identity_id=${candidate.identity_id}))`;
  },
  /** `supersedes` is the retired claim of the same account that an administrator replaces; both change together or not at all. */
  async claim(
    candidate: NewBinding,
    context?: { actor: RequestActor; requestId?: string | null; via?: string },
    supersedes?: string,
  ): Promise<Binding[]> {
    await sql.begin(async (tx) => {
      if (supersedes) {
        const replaced = await tx`UPDATE filesv2.bases SET superseded_at=now() WHERE id=${supersedes}::uuid
          AND area=${candidate.area} AND kind=${candidate.kind} AND identity_id=${candidate.identity_id}
          AND lifecycle='retired' AND superseded_at IS NULL RETURNING id`;
        // Another request was first; its claim answers below.
        if (!replaced.length) return;
      }
      const [created] = await tx<
        { id: string }[]
      >`INSERT INTO filesv2.bases (area,kind,identity_id,identity_name,root,path,uid_number,gid_number)
        VALUES (${candidate.area},${candidate.kind},${candidate.identity_id},${candidate.identity_name},${candidate.root},${candidate.path},${candidate.uid_number},${candidate.gid_number})
        ON CONFLICT DO NOTHING RETURNING id`;
      // Without the new claim the old one stays the current one.
      if (supersedes && !created) throw new Error("A retired storage was not replaced");
      if (created && context) {
        const user = context.actor.kind === "user" ? context.actor.user : context.actor.delegatedUser;
        await audit.record(
          {
            action: "filesv2.adopt",
            outcome: "allowed",
            actor: { userId: user?.id, uid: user?.uid },
            target: { type: "filesv2.directory", id: created.id, label: candidate.path },
            requestId: context.requestId,
            metadata: { area: candidate.area, root: candidate.root, via: context.via ?? "system" },
          },
          tx,
        );
      }
    });
    return this.find(candidate);
  },
  async byId(id: string): Promise<Binding | null> {
    const [row] = await sql<
      Binding[]
    >`SELECT id,lifecycle,area,kind,identity_id,identity_name,root,path,uid_number::double precision AS uid_number,gid_number::double precision AS gid_number FROM filesv2.bases WHERE id=${id}::uuid`;
    return row ?? null;
  },
  /** The root of the storage an account or group already has. */
  async rootOf(area: NewBinding["area"], kind: NewBinding["kind"], identityId: string): Promise<string | null> {
    const [row] = await sql<{ root: string }[]>`SELECT root FROM filesv2.bases
      WHERE area=${area} AND kind=${kind} AND identity_id=${identityId}::uuid AND superseded_at IS NULL`;
    return row?.root ?? null;
  },
  /** Whether another account or group holds a claim of this name, on any root, under any path and in any state. */
  async nameTaken(candidate: Pick<NewBinding, "area" | "kind" | "identity_id" | "identity_name">): Promise<boolean> {
    const rows = await sql`SELECT 1 FROM filesv2.bases WHERE area=${candidate.area} AND kind=${candidate.kind}
      AND identity_name=${candidate.identity_name} AND identity_id<>${candidate.identity_id}::uuid AND superseded_at IS NULL LIMIT 1`;
    return rows.length > 0;
  },
  async anyOn(root: string): Promise<boolean> {
    return (await sql`SELECT 1 FROM filesv2.bases WHERE root=${root} LIMIT 1`).length > 0;
  },
  /** Several bindings in one statement, for lists that point at many (favorites, recent entries). */
  async byIds(ids: readonly string[]): Promise<Binding[]> {
    if (ids.length === 0) return [];
    return sql<
      Binding[]
    >`SELECT id,lifecycle,area,kind,identity_id,identity_name,root,path,uid_number::double precision AS uid_number,gid_number::double precision AS gid_number FROM filesv2.bases WHERE id = ANY(${[...ids]}::uuid[])`;
  },
  async path(root: string, path: string): Promise<Binding | null> {
    const rows = await sql<
      Binding[]
    >`SELECT id,lifecycle,area,kind,identity_id,identity_name,root,path,uid_number::double precision AS uid_number,gid_number::double precision AS gid_number FROM filesv2.bases WHERE root=${root} AND path=${path} AND superseded_at IS NULL`;
    return rows[0] ?? null;
  },
  /** The current claim of an account or a group, on whichever storage. */
  async current(area: NewBinding["area"], kind: NewBinding["kind"], identityId: string): Promise<Binding | null> {
    const [row] = await sql<
      Binding[]
    >`SELECT id,lifecycle,area,kind,identity_id,identity_name,root,path,uid_number::double precision AS uid_number,gid_number::double precision AS gid_number FROM filesv2.bases
      WHERE area=${area} AND kind=${kind} AND identity_id=${identityId}::uuid AND superseded_at IS NULL`;
    return row ?? null;
  },
  /** The retired storage a directory belonged to, current or superseded. Its files stay there after a move. */
  async retiredHere(root: string, path: string): Promise<Binding | null> {
    const [row] = await sql<
      Binding[]
    >`SELECT id,lifecycle,area,kind,identity_id,identity_name,root,path,uid_number::double precision AS uid_number,gid_number::double precision AS gid_number FROM filesv2.bases
      WHERE root=${root} AND path=${path} AND lifecycle='retired' ORDER BY superseded_at DESC NULLS FIRST LIMIT 1`;
    return row ?? null;
  },
};
