import type { BaseGroup, GroupMember, MutationResult, UserProvider } from "../../contracts/shared";
import { wakeIdentityAccessChanged } from "../../events/app-access";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { getServiceIpaSession } from "../ipa/service-account";
import { toPgUuidArray } from "../postgres";
import { providers } from "../providers";
import type { AccountsActor } from "./authz";
import { buildBaseGroup, personalOwnerJoin } from "./base-group";
import { buildManagedGroupScopeCondition, buildMemberGroupScopeCondition } from "./group-sql";
import * as localGroups from "./local-groups";
import { posix } from "./posix";

type DbRow = Record<string, unknown>;

/** A membership or management change has committed when it returns; open connections hear it now. */
const woke = <T>(result: MutationResult<T>): MutationResult<T> => {
  if (result.ok) wakeIdentityAccessChanged();
  return result;
};

/** `direct`: the groups a user is in directly (no inherited ones), the same rows `users.getGroupIds` reads. */
type GroupListScope = "all" | "member" | "managed" | "direct";

const getGroup = async (id: string): Promise<BaseGroup | null> => {
  const [row] = await sql<DbRow[]>`
    SELECT g.id, g.provider, g.name, g.label, g.description, g.gid_number, personal_owner.*
    FROM auth.groups g
    ${personalOwnerJoin()}
    WHERE g.id = ${id}::uuid
  `;
  if (!row) return null;
  return buildBaseGroup(row);
};

const listCanonical = async (params: {
  ids?: string[];
  userId?: string;
  scope?: GroupListScope;
  search?: string;
  provider?: UserProvider;
  page?: number;
  perPage?: number;
}): Promise<{
  groups: BaseGroup[];
  total: number;
  pagination: { page: number; perPage: number; totalPages: number; hasNext: boolean };
}> => {
  const page = params.page ?? 1;
  const perPage = params.perPage ?? 100;
  const offset = (page - 1) * perPage;
  const pattern = params.search ? `%${freeipa.util.escapeLike(params.search.toLowerCase())}%` : null;
  const ids = params.ids ?? [];
  const scope = params.scope ?? (params.userId ? "member" : "all");
  const scopeUserId = params.userId ?? "00000000-0000-0000-0000-000000000000";
  const idsCondition = ids.length === 0 ? sql`TRUE` : sql`g.id = ANY(${toPgUuidArray(ids)}::uuid[])`;

  if (params.ids && params.ids.length === 0) {
    return {
      groups: [],
      total: 0,
      pagination: {
        page,
        perPage,
        totalPages: 0,
        hasNext: false,
      },
    };
  }

  const rows = await sql<DbRow[]>`
    SELECT g.id, g.provider, g.name, g.label, g.description, g.gid_number, personal_owner.*, COUNT(*) OVER() AS total
    FROM auth.groups g
    ${personalOwnerJoin()}
    WHERE (${params.provider ?? null}::text IS NULL OR g.provider = ${params.provider ?? null})
      AND ${idsCondition}
      AND NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id)
      AND (
        ${scope === "all"} = true
        OR ${params.userId ?? null}::uuid IS NULL
        OR (${scope === "member"} = true AND ${buildMemberGroupScopeCondition({ userId: scopeUserId, groupProvider: sql`g.provider` })})
        OR (${scope === "managed"} = true AND ${buildManagedGroupScopeCondition({ userId: scopeUserId, groupProvider: sql`g.provider` })})
        OR (${scope === "direct"} = true AND g.id IN (SELECT ug.group_id FROM auth.user_groups_v2 ug WHERE ug.user_id = ${scopeUserId}::uuid))
      )
      AND (
        ${pattern}::text IS NULL
        OR (LOWER(g.name) LIKE ${pattern} ESCAPE '\\' OR LOWER(g.label) LIKE ${pattern} ESCAPE '\\')
        OR LOWER(COALESCE(g.description, '')) LIKE ${pattern} ESCAPE '\\'
      )
    ORDER BY g.name
    LIMIT ${perPage}
    OFFSET ${offset}
  `;

  // A page past the end has no rows to carry the window count; the total still counts every match.
  let total = rows.length > 0 ? Number((rows[0] as Record<string, unknown>).total) : 0;
  if (!rows.length && page > 1) total = (await listCanonical({ ...params, page: 1, perPage: 1 })).total;
  return {
    groups: rows.map(buildBaseGroup),
    total,
    pagination: {
      page,
      perPage,
      totalPages: Math.ceil(total / perPage),
      hasNext: page * perPage < total,
    },
  };
};

export const list = async (params: {
  ids?: string[];
  userId?: string;
  scope?: GroupListScope;
  search?: string;
  provider?: UserProvider;
  page?: number;
  perPage?: number;
}) => {
  return listCanonical(params);
};

export const get = async (params: { id: string }): Promise<BaseGroup | null> => {
  return getGroup(params.id);
};

export const getMembers = async (params: {
  id: string;
  provider?: UserProvider;
  type?: GroupMember["type"];
  recursive?: boolean;
}): Promise<GroupMember[]> => {
  const provider = params.provider ?? (await getGroup(params.id))?.provider;
  if (provider === "local") return localGroups.getMembers(params);
  if (!provider || params.type === "service_account") return [];
  return providers.ipa.groups.getMembers({ ...params, type: params.type });
};

export const getManagers = async (params: {
  id: string;
  provider?: UserProvider;
  type?: "user" | "group";
  recursive?: boolean;
}): Promise<GroupMember[]> => {
  const provider = params.provider ?? (await getGroup(params.id))?.provider;
  if (provider === "local") return localGroups.getManagers(params);
  if (!provider) return [];
  return providers.ipa.groups.getManagers(params);
};

export const getParents = async (params: { id: string; provider?: UserProvider; recursive?: boolean }): Promise<string[]> => {
  const provider = params.provider ?? (await getGroup(params.id))?.provider;
  if (provider === "local") return localGroups.getParents(params);
  if (!provider) return [];
  return providers.ipa.groups.getParents(params);
};

export const getManagedGroups = async (params: { id: string; provider?: UserProvider }): Promise<string[]> => {
  const provider = params.provider ?? (await getGroup(params.id))?.provider;
  if (provider === "local") return localGroups.getManagedGroups(params);
  if (!provider) return [];
  return providers.ipa.groups.getManagedGroups(params);
};

export const create = async (params: {
  actor: AccountsActor;
  provider: UserProvider;
  name: string;
  description?: string;
  posix?: boolean;
}): Promise<MutationResult<BaseGroup>> => {
  if (params.provider === "local") {
    if (params.posix) return { ok: true, data: await posix.createGroup({ id: params.actor.userId, roles: params.actor.roles }, params) };
    return localGroups.create({ name: params.name, description: params.description });
  }
  const serviceSession = await getServiceIpaSession();
  if (!serviceSession.ok) return serviceSession;
  return providers.ipa.groups.add({
    ipaSession: serviceSession.data,
    cn: params.name
      .toLowerCase()
      .replace(/[_ ]/g, "-")
      .replace(/[^a-z0-9-]/g, ""),
    description: params.description,
    posix: params.posix,
  });
};

export const update = async (params: { id: string; provider?: UserProvider; description: string }): Promise<MutationResult<void>> => {
  const provider = params.provider ?? (await getGroup(params.id))?.provider;
  if (provider === "local") return localGroups.update({ id: params.id, description: params.description });
  const serviceSession = await getServiceIpaSession();
  if (!serviceSession.ok) return serviceSession;
  return providers.ipa.groups.update({
    ipaSession: serviceSession.data,
    id: params.id,
    description: params.description,
  });
};

export const remove = async (params: { actor?: AccountsActor; id: string; provider?: UserProvider }): Promise<MutationResult<void>> => {
  const provider = params.provider ?? (await getGroup(params.id))?.provider;
  if (provider === "local") return woke(await localGroups.remove({ id: params.id }));
  const serviceSession = await getServiceIpaSession();
  if (!serviceSession.ok) return serviceSession;
  return woke(
    await providers.ipa.groups.remove({
      actor: params.actor,
      ipaSession: serviceSession.data,
      id: params.id,
    }),
  );
};

export const makePosix = async (params: {
  actor: AccountsActor;
  id: string;
  provider?: UserProvider;
}): Promise<MutationResult<{ gidnumber: number | null }>> => {
  const provider = (await getGroup(params.id))?.provider;
  if (!provider) return { ok: false, error: "Group not found", status: 404 };
  if (provider === "local") {
    const result = await posix.provisionGroup({ id: params.actor.userId, roles: params.actor.roles }, params.id);
    return { ok: true, data: { gidnumber: result.gidNumber } };
  }
  const serviceSession = await getServiceIpaSession();
  if (!serviceSession.ok) return serviceSession;
  return providers.ipa.groups.makePosix({
    ipaSession: serviceSession.data,
    id: params.id,
  });
};

export const addMember = async (params: {
  id: string;
  provider?: UserProvider;
  user?: string;
  group?: string;
  serviceAccount?: string;
}): Promise<MutationResult<void>> => {
  const provider = (await getGroup(params.id))?.provider;
  if (provider === "local")
    return woke(
      await localGroups.addMember({ id: params.id, user: params.user, group: params.group, serviceAccount: params.serviceAccount }),
    );
  if (params.serviceAccount)
    return { ok: false, error: "Service accounts can only join local Cloud groups, not directory groups", status: 400 };
  const serviceSession = await getServiceIpaSession();
  if (!serviceSession.ok) return serviceSession;
  return woke(
    await providers.ipa.groups.addMember({
      ipaSession: serviceSession.data,
      id: params.id,
      user: params.user,
      group: params.group,
    }),
  );
};

export const removeMember = async (params: {
  actor?: AccountsActor;
  id: string;
  provider?: UserProvider;
  user?: string;
  group?: string;
  serviceAccount?: string;
}): Promise<MutationResult<void>> => {
  const provider = (await getGroup(params.id))?.provider;
  if (provider === "local")
    return woke(
      await localGroups.removeMember({ id: params.id, user: params.user, group: params.group, serviceAccount: params.serviceAccount }),
    );
  if (params.serviceAccount)
    return { ok: false, error: "Service accounts can only join local Cloud groups, not directory groups", status: 400 };
  const serviceSession = await getServiceIpaSession();
  if (!serviceSession.ok) return serviceSession;
  return woke(
    await providers.ipa.groups.removeMember({
      actor: params.actor,
      ipaSession: serviceSession.data,
      id: params.id,
      user: params.user,
      group: params.group,
    }),
  );
};

export const addManager = async (params: {
  id: string;
  provider?: UserProvider;
  user?: string;
  group?: string;
  serviceAccount?: string;
}): Promise<MutationResult<void>> => {
  const provider = (await getGroup(params.id))?.provider;
  if (provider === "local")
    return woke(
      await localGroups.addManager({ id: params.id, user: params.user, group: params.group, serviceAccount: params.serviceAccount }),
    );
  if (params.serviceAccount) return { ok: false, error: "Machine management requires a local group", status: 400 };
  const serviceSession = await getServiceIpaSession();
  if (!serviceSession.ok) return serviceSession;
  return woke(
    await providers.ipa.groups.addManager({
      ipaSession: serviceSession.data,
      id: params.id,
      user: params.user,
      group: params.group,
    }),
  );
};

export const removeManager = async (params: {
  id: string;
  provider?: UserProvider;
  user?: string;
  group?: string;
  serviceAccount?: string;
}): Promise<MutationResult<void>> => {
  const provider = (await getGroup(params.id))?.provider;
  if (provider === "local")
    return woke(
      await localGroups.removeManager({ id: params.id, user: params.user, group: params.group, serviceAccount: params.serviceAccount }),
    );
  if (params.serviceAccount) return { ok: false, error: "Machine management requires a local group", status: 400 };
  const serviceSession = await getServiceIpaSession();
  if (!serviceSession.ok) return serviceSession;
  return woke(
    await providers.ipa.groups.removeManager({
      ipaSession: serviceSession.data,
      id: params.id,
      user: params.user,
      group: params.group,
    }),
  );
};
