import { ACCOUNT_SOURCE_LIMITS, type SourceAccountBinding, type SourceAdminGuardResult, SourceHandleSchema } from "@k2b/cloud/contracts";
import { accountSource, audit, getFreeIpaConfig, logger, settings } from "@k2b/cloud/services";
import { type AccountActionNoticeInput, renderAccountActionNotice } from "@k2b/cloud/shared";
import { z } from "zod";
import { directoryBounds, type SnapshotScope } from "../accounts/snapshot";
import { accountSyncRuntime } from "../accounts/sync";
import { type GroupDirectory, groupDirectory } from "./directory";
import {
  accountClassifier,
  affectedAccounts,
  containedGroups,
  type DirectoryFacts,
  effectiveMembers,
  type GroupActor,
  type GroupChange,
  isRemoval,
  managerMayWrite,
  managersOf,
  peopleOf,
  type Relation,
  viaGroups,
} from "./model";
import { byName, OVERVIEW_MEMBERS } from "./order";
import { corePendingRuntime, drainPending } from "./pending";
import { commitChange, keepHandleRelease, markSyncDue, pendingForGroup, readFacts } from "./store";

export const CreateGroupSchema = z
  .object({ handle: SourceHandleSchema, description: z.string().max(2000).default(""), posix: z.boolean().default(false) })
  .strict();
export const UpdateGroupSchema = z.object({ description: z.string().max(2000) }).strict();
export const RelationSchema = z.object({ kind: z.enum(["user", "group"]), externalId: z.string().min(1).max(255) }).strict();
export const GroupListSchema = z.object({
  search: z.string().max(255).optional(),
  scope: z.enum(["all", "managed", "member", "direct"]).default("all"),
  after: z.string().max(255).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
});

export type GroupFailureCode =
  | "forbidden"
  | "not_owner"
  | "facts_unavailable"
  | "not_found"
  | "directory_limit"
  | "remove_admin_first"
  | "unavailable"
  | "invalid_input"
  | "handle_taken"
  | "directory_refused"
  | "directory_unavailable"
  | "entry_changed";
export type GroupFailure = {
  code: GroupFailureCode;
  message: string;
  accounts?: Extract<SourceAdminGuardResult, { outcome: "remove_admin_first" }>["accounts"];
  suggestion?: string;
};
export type GroupResult<T> = { ok: true; data: T } | { ok: false; error: GroupFailure };
const fail = (code: GroupFailureCode, message: string): { ok: false; error: GroupFailure } => ({ ok: false, error: { code, message } });
const log = logger("freeipa:groups");
type GroupSource = Pick<
  typeof accountSource,
  | "status"
  | "externalIdOf"
  | "adminGuard"
  | "reserveHandle"
  | "releaseHandle"
  | "groupAccess"
  | "setMemberships"
  | "upsertGroup"
  | "removeGroup"
>;
export type GroupDeps = {
  source: GroupSource;
  directory: GroupDirectory;
  read: typeof readFacts;
  commit: typeof commitChange;
  scope: () => Promise<SnapshotScope>;
  invalidate: typeof markSyncDue;
  deliver: typeof drainPending;
  resync: () => Promise<unknown>;
  schedulePending: () => Promise<unknown>;
  audit: (entry: Parameters<typeof audit.record>[0]) => Promise<unknown>;
  notice: (input: AccountActionNoticeInput) => Promise<string | null>;
};
const defaults: GroupDeps = {
  source: accountSource,
  directory: groupDirectory,
  read: readFacts,
  commit: commitChange,
  invalidate: markSyncDue,
  scope: async () => {
    const config = await getFreeIpaConfig();
    return {
      baseGroups: config.groupsBaseSync,
      realmGroups: config.groupsBaseIpaRealm,
      excludedGroups: config.groupsExcluded,
      adminGroups: config.adminGroups,
    };
  },
  deliver: drainPending,
  resync: () => accountSyncRuntime.submit(`groups:${crypto.randomUUID()}`),
  schedulePending: corePendingRuntime.submit,
  audit: (entry) => audit.record(entry),
  notice: async (input) => renderAccountActionNotice((await settings.get<string>("user.action_notice")) ?? "", input),
};

/**
 * Local Core admins need no directory binding. Managers need the same usable binding before and after the fact read.
 * A caller checking many groups passes `members` from `effectiveMembers` once.
 */
export const mayManage = (
  actor: GroupActor,
  facts: DirectoryFacts,
  group: string,
  before: SourceAccountBinding,
  after: SourceAccountBinding,
  members?: ReadonlyMap<string, ReadonlySet<string>>,
): boolean => {
  if (actor.roles.includes("admin")) return true;
  return (
    facts.ready &&
    !facts.syncDue &&
    before.owned &&
    after.owned &&
    before.usable &&
    after.usable &&
    before.profile === "user" &&
    after.profile === "user" &&
    before.externalId !== null &&
    before.externalId === after.externalId &&
    before.generation === facts.generation &&
    after.generation === facts.generation &&
    managersOf(facts, group, members).includes(before.externalId)
  );
};

const noticeActions: Record<GroupChange["operation"], AccountActionNoticeInput["action"]> = {
  create: "group.create",
  update: "group.update",
  make_posix: "group.posix",
  delete: "group.delete",
  member_add: "group.member.add",
  member_remove: "group.member.remove",
  manager_add: "group.manager.add",
  manager_remove: "group.manager.remove",
};

export const createGroupService = (overrides: Partial<GroupDeps> = {}) => {
  const deps: GroupDeps = { ...defaults, ...overrides };
  const view = async (actor: GroupActor) => {
    if (!actor.roles.includes("user") && !actor.roles.includes("admin")) return fail("forbidden", "A full Cloud account is required.");
    const before = await deps.source.externalIdOf({ account: actor.userId });
    if (!before.ok) return fail("unavailable", before.error.message);
    if (!before.data.owned) return fail("not_owner", "This application does not manage the FreeIPA account source yet.");
    const facts = await deps.read();
    const after = await deps.source.externalIdOf({ account: actor.userId });
    if (!after.ok) return fail("unavailable", after.error.message);
    if (!after.data.owned) return fail("not_owner", "This application no longer manages the account source.");
    if (
      !facts.ready ||
      facts.generation === null ||
      facts.syncDue ||
      facts.generation !== before.data.generation ||
      facts.generation !== after.data.generation
    )
      return fail("facts_unavailable", "A current complete directory synchronization is required. Run synchronization and retry.");
    return { ok: true as const, data: { facts, before: before.data, after: after.data } };
  };

  /**
   * One guard call carries at most one contract's worth of accounts; a change that reaches more people asks in
   * pieces and names every administrator any piece reports. It always asks at least once. `affected` holds directory
   * users, which the known-name bound keeps within two pieces.
   */
  const adminGuard = async (externalIds: string[]): ReturnType<GroupDeps["source"]["adminGuard"]> => {
    const accounts: Extract<SourceAdminGuardResult, { outcome: "remove_admin_first" }>["accounts"] = [];
    let start = 0;
    do {
      const guarded = await deps.source.adminGuard({ externalIds: externalIds.slice(start, start + ACCOUNT_SOURCE_LIMITS.accounts) });
      if (!guarded.ok) return guarded;
      if (guarded.data.outcome === "remove_admin_first") accounts.push(...guarded.data.accounts);
      start += ACCOUNT_SOURCE_LIMITS.accounts;
    } while (start < externalIds.length);
    if (!accounts.length) return { ok: true, data: { outcome: "allowed" } };
    accounts.sort((a, b) => (a.handle === b.handle ? (a.externalId < b.externalId ? -1 : 1) : a.handle < b.handle ? -1 : 1));
    return { ok: true, data: { outcome: "remove_admin_first", accounts } };
  };

  const perform = async (actor: GroupActor, change: GroupChange) => {
    // Permission and current facts precede reservation, guard and every directory RPC.
    if (!actor.roles.includes("admin") && !managerMayWrite(change)) return fail("forbidden", "Cloud administrator access is required.");
    const current = await view(actor);
    if (!current.ok) return current;
    const { facts, before, after } = current.data;
    const target = change.operation === "create" ? null : facts.groups.find((g) => g.externalId === change.id);
    if (target === undefined) return fail("not_found", "The group is not in the stored directory facts.");
    if (target?.privateGroup) return fail("directory_refused", "FreeIPA manages this private group with its user account.");
    if (!actor.roles.includes("admin") && (!target || !mayManage(actor, facts, target.externalId, before, after)))
      return fail("forbidden", "Only a Cloud administrator or an effective manager of this group may change its members.");
    let memberHandle: string | undefined;
    if ("member" in change) {
      memberHandle = (change.member.kind === "user" ? facts.users : facts.groups).find(
        (m) => m.externalId === change.member.externalId,
      )?.handle;
      if (!memberHandle) return fail("facts_unavailable", "The member's directory identity is missing. Run synchronization and retry.");
      const bounds = directoryBounds(facts.groups.filter((g) => g.excluded).length);
      const relations = facts.memberUsers.length + facts.memberGroups.length + facts.managerUsers.length + facts.managerGroups.length;
      if (change.operation.endsWith("add") && relations >= bounds.relations)
        return fail("directory_limit", "The directory relation budget is full. Remove a relation before adding another.");
    }
    const affected = affectedAccounts(facts, change);
    const scope = await deps.scope();
    if (change.operation === "member_add") {
      // One full synchronization carries at most one contract's worth of accounts in scope. A change that would
      // bring more people into scope would stop every later synchronization, so it is refused before FreeIPA.
      // The app stores no expiry, so expired members count too: the bound refuses early, never late.
      const edges = change.member.kind === "user" ? "memberUsers" : "memberGroups";
      const next = { ...facts, [edges]: [...facts[edges], { group: change.id, member: change.member.externalId }] };
      const classify = accountClassifier(next, scope);
      const known = new Set(facts.accounts.map((account) => account.externalId));
      const entering = affected.filter((id) => !known.has(id) && classify(id).inScope).length;
      if (known.size + entering > ACCOUNT_SOURCE_LIMITS.accounts)
        return fail(
          "directory_limit",
          `This change adds ${entering} directory members to the synchronized scope who are not synchronized yet, expired ones included; with the ${known.size} synchronized accounts that exceeds the ${ACCOUNT_SOURCE_LIMITS.accounts} one synchronization carries.`,
        );
    }
    if (isRemoval(change)) {
      const guarded = await adminGuard(affected);
      if (!guarded.ok) return fail("unavailable", guarded.error.message);
      if (guarded.data.outcome === "remove_admin_first")
        return {
          ok: false as const,
          error: {
            code: "remove_admin_first" as const,
            message: `Remove administrator authority first: ${guarded.data.accounts.map((a) => a.displayName || a.handle).join(", ")}.`,
            accounts: guarded.data.accounts,
          },
        };
    }
    const owner = await deps.source.status();
    if (!owner.ok) return fail("unavailable", owner.error.message);
    if (!owner.data.owned || !owner.data.next) return fail("not_owner", "This application does not manage the account source.");
    if (owner.data.generation !== facts.generation)
      return fail("facts_unavailable", "The directory facts changed generation. Run synchronization and retry.");
    const checked = await deps.read();
    if (checked.version !== facts.version || checked.generation !== facts.generation || checked.syncDue)
      return fail("facts_unavailable", "The directory facts changed during this action. Retry with current facts.");
    let reservation: string | undefined;
    if (change.operation === "create") {
      if (facts.groups.filter((g) => !g.excluded).length >= ACCOUNT_SOURCE_LIMITS.groups)
        return fail("directory_limit", `Cloud carries at most ${ACCOUNT_SOURCE_LIMITS.groups} source groups.`);
      const reserved = await deps.source.reserveHandle({ kind: "group", handle: change.handle, exclusive: true });
      if (!reserved.ok)
        return {
          ok: false as const,
          error: {
            code: reserved.error.code === "handle_taken" ? ("handle_taken" as const) : ("unavailable" as const),
            message: reserved.error.message,
            suggestion: reserved.error.suggestion,
          },
        };
      reservation = reserved.data.reservation;
      if (!reservation) return fail("unavailable", "Core did not confirm an exclusive group reservation. Run synchronization and retry.");
    }
    const written = await deps.directory(change, target, memberHandle);
    if (!written.ok) {
      if (change.operation === "create" && reservation && !written.uncertain) {
        const released = await deps.source.releaseHandle({ kind: "group", handle: change.handle, reservation });
        if (!released.ok) {
          await keepHandleRelease(change.handle, reservation, owner.data.next.observedAt);
          await deps.schedulePending().catch(() => undefined); // startup and the cron also find durable rows
        }
      }
      if (written.uncertain || written.code === "entry_changed") {
        await deps.invalidate();
        await deps.resync().catch(() => undefined);
      }
      return { ok: false as const, error: { code: written.code, message: written.message } };
    }
    // Reserve a clock marker after the directory write, so a sync that started during its RPC cannot overwrite it.
    const clock = await deps.source.status();
    const observedAt = clock.ok && clock.data.owned && clock.data.next ? clock.data.next.observedAt : owner.data.next.observedAt;
    let warning: string | null = null;
    if (isRemoval(change)) {
      const guarded = await adminGuard(affected);
      if (!guarded.ok || guarded.data.outcome !== "allowed") {
        warning = "Administrator state changed while FreeIPA applied the change. Synchronization is required.";
        await deps.audit({
          action: "freeipa.group.admin_race",
          outcome: "failed",
          actor,
          target: { type: "group", id: written.group.externalId, label: written.group.handle, provider: "ipa" },
          metadata: { affected, accounts: guarded.ok && guarded.data.outcome === "remove_admin_first" ? guarded.data.accounts : [] },
        });
      }
    }
    const currentClock = clock.ok && clock.data.owned && clock.data.next !== null;
    const committed = await deps.commit(facts, change, written.group, observedAt, scope, warning !== null || !currentClock);
    if (committed.raced) {
      log.warn("Directory facts changed while FreeIPA applied a group change", { group: written.group.externalId });
      await deps.audit({
        action: "freeipa.group.directory_race",
        outcome: "failed",
        actor,
        target: { type: "group", id: written.group.externalId, label: written.group.handle, provider: "ipa" },
        metadata: { before: facts.version, committed: committed.version },
      });
    }
    if (committed.syncDue) await deps.resync().catch(() => undefined);
    // The request does at most one Core delivery; the bounded job drains the rest.
    await deps.deliver(deps.source, 1).catch(() => undefined);
    const pending = await pendingForGroup(written.group.externalId);
    if (pending.changes) await deps.schedulePending().catch(() => undefined);
    const notice = await deps
      .notice({
        action: noticeActions[change.operation],
        id: written.group.externalId,
        name: written.group.handle,
        provider: "ipa",
        relatedId: "member" in change ? change.member.externalId : "",
      })
      .catch(() => null);
    return { ok: true as const, data: { group: written.group, pending, notice, warning } };
  };

  const write = async (actor: GroupActor, change: GroupChange) => {
    const target = {
      type: "group",
      id: change.operation === "create" ? undefined : change.id,
      label: change.operation === "create" ? change.handle : undefined,
      provider: "ipa",
    };
    let result: Awaited<ReturnType<typeof perform>>;
    try {
      result = await perform(actor, change);
    } catch (error) {
      log.error("FreeIPA group change could not be completed", {
        operation: change.operation,
        error: error instanceof Error ? error.message : String(error),
      });
      await deps.invalidate().catch(() => undefined);
      await deps.resync().catch(() => undefined);
      result = fail(
        "unavailable",
        "The change could not be confirmed. Run synchronization before retrying; FreeIPA may already have applied it.",
      );
    }
    const completedTarget = result.ok ? { ...target, id: result.data.group.externalId, label: result.data.group.handle } : target;
    await deps.audit({
      action: `freeipa.group.${change.operation}`,
      outcome: result.ok ? "allowed" : "denied",
      actor,
      target: completedTarget,
      ...(result.ok ? {} : { reason: result.error.code, error: result.error }),
      metadata: "member" in change ? { member: change.member } : {},
    });
    if (result.ok && result.data.pending.changes)
      await deps.audit({
        action: "freeipa.group.core_pending",
        outcome: "allowed",
        actor,
        target: completedTarget,
        reason: "Directory changed, Cloud still applying",
        metadata: { people: result.data.pending.people, changes: result.data.pending.changes },
      });
    return result;
  };

  return {
    candidates: async (actor: GroupActor, input: { kind: "user" | "group"; search?: string; after?: string }) => {
      const state = await view(actor);
      if (!state.ok) return state;
      const search = input.search?.toLowerCase();
      const items = (input.kind === "user" ? peopleOf(state.data.facts) : state.data.facts.groups.filter((g) => !g.excluded)).filter(
        (item) =>
          !search ||
          item.externalId === input.search ||
          item.handle.toLowerCase().includes(search) ||
          ("displayName" in item && !!item.displayName?.toLowerCase().includes(search)),
      );
      if (input.after && !items.some((item) => item.externalId === input.after))
        return fail("invalid_input", "The cursor is no longer in these results. Restart the search.");
      const start = input.after ? items.findIndex((item) => item.externalId === input.after) + 1 : 0;
      const page = items.slice(start, start + 100);
      return { ok: true as const, data: { items: page, next: start + 100 < items.length ? (page.at(-1)?.externalId ?? null) : null } };
    },
    list: async (actor: GroupActor, input: z.input<typeof GroupListSchema> = {}) => {
      const parsed = GroupListSchema.safeParse(input);
      if (!parsed.success) return fail("invalid_input", parsed.error.issues[0]?.message ?? "Invalid group query.");
      const state = await view(actor);
      if (!state.ok) return state;
      const { facts, before, after } = state.data;
      const { scope, search, after: cursor, limit } = parsed.data;
      const account = before.externalId === after.externalId ? before.externalId : null;
      // One closure serves every group's count, member scope and manager check on this request.
      const members = effectiveMembers(facts);
      const people = new Set(facts.users.map((u) => u.externalId));
      const memberGroups = new Set(
        account ? facts.groups.filter((g) => members.get(g.externalId)?.has(account)).map((g) => g.externalId) : [],
      );
      const directGroups = new Set(facts.memberUsers.filter((m) => m.member === account).map((m) => m.group));
      const matching = facts.groups.filter(
        (g) =>
          !g.excluded &&
          (!search || `${g.handle} ${g.description ?? ""}`.toLowerCase().includes(search.toLowerCase())) &&
          (scope === "all" ||
            (scope === "managed"
              ? mayManage({ ...actor, roles: actor.roles.filter((r) => r !== "admin") }, facts, g.externalId, before, after, members)
              : scope === "member"
                ? memberGroups.has(g.externalId)
                : directGroups.has(g.externalId))),
      );
      if (cursor && !matching.some((g) => g.externalId === cursor))
        return fail("invalid_input", "The cursor is no longer in these results. Restart the list.");
      const start = cursor ? matching.findIndex((g) => g.externalId === cursor) + 1 : 0;
      const page = matching.slice(start, start + limit).map((g) => ({
        ...g,
        // The people `members(…, direct=false)` lists, and the same rule as `get().canManage`.
        members: [...(members.get(g.externalId) ?? [])].filter((id) => people.has(id)).length,
        canManage: !g.privateGroup && mayManage(actor, facts, g.externalId, before, after, members),
      }));
      return {
        ok: true as const,
        data: { groups: page, next: start + limit < matching.length ? (page.at(-1)?.externalId ?? null) : null },
      };
    },
    get: async (actor: GroupActor, id: string) => {
      const state = await view(actor);
      if (!state.ok) return state;
      const { facts, before, after } = state.data;
      const group = facts.groups.find((g) => g.externalId === id && !g.excluded);
      if (!group) return fail("not_found", "No such group in the current directory facts.");
      const parents = new Set(facts.memberGroups.filter((e) => e.member === id).map((e) => e.group));
      return {
        ok: true as const,
        data: {
          group,
          canManage: !group.privateGroup && mayManage(actor, facts, id, before, after),
          // Facts list groups by handle.
          parents: facts.groups
            .filter((g) => !g.excluded && parents.has(g.externalId))
            .map(({ externalId, handle, description }) => ({ externalId, handle, description })),
          pending: await pendingForGroup(id),
        },
      };
    },
    members: async (actor: GroupActor, id: string, direct = false) => {
      const state = await view(actor);
      if (!state.ok) return state;
      const { facts } = state.data;
      if (!facts.groups.some((g) => g.externalId === id && !g.excluded)) return fail("not_found", "No such group.");
      const nested = new Set(
        direct ? facts.memberGroups.filter((e) => e.group === id).map((e) => e.member) : containedGroups(facts, id).filter((g) => g !== id),
      );
      const via = direct ? null : viaGroups(facts, id);
      const ids = new Set(via ? via.keys() : facts.memberUsers.filter((e) => e.group === id).map((e) => e.member));
      return {
        ok: true as const,
        data: {
          users: peopleOf(facts, ids).map((person) => ({ ...person, via: via?.get(person.externalId) ?? null })),
          groups: facts.groups.filter((g) => !g.excluded && nested.has(g.externalId)),
        },
      };
    },
    managers: async (actor: GroupActor, id: string) => {
      const state = await view(actor);
      if (!state.ok) return state;
      const { facts } = state.data;
      if (!facts.groups.some((g) => g.externalId === id && !g.excluded)) return fail("not_found", "No such group.");
      return {
        ok: true as const,
        data: {
          users: peopleOf(facts, new Set(facts.managerUsers.filter((e) => e.group === id).map((e) => e.member))),
          groups: facts.groups.filter((g) => !g.excluded && facts.managerGroups.some((e) => e.group === id && e.member === g.externalId)),
          effective: peopleOf(facts, new Set(managersOf(facts, id))),
        },
      };
    },
    access: async (actor: GroupActor, id: string) => {
      if (!actor.roles.includes("admin")) return fail("forbidden", "Cloud administrator access is required.");
      const state = await view(actor);
      if (!state.ok) return state;
      const result = await deps.source.groupAccess({ externalId: id });
      return result.ok ? { ok: true as const, data: result.data } : fail("unavailable", result.error.message);
    },
    /**
     * Everything the group screen shows of one group from one read of the facts: the group, its parents, the groups it
     * contains and its managers with their effective people, the first `limit` members of the chosen kind (by name),
     * both member counts, the delivery state and, for an administrator, the grants deleting it removes. `members` and
     * `managers` stay the routes for the whole lists.
     */
    overview: async (actor: GroupActor, id: string, input: { direct?: boolean; limit?: number } = {}) => {
      const state = await view(actor);
      if (!state.ok) return state;
      const { facts, before, after } = state.data;
      const group = facts.groups.find((g) => g.externalId === id && !g.excluded);
      if (!group) return fail("not_found", "No such group in the current directory facts.");
      const effective = effectiveMembers(facts);
      const people = new Set(facts.users.map((u) => u.externalId));
      const count = (groupId: string) => [...(effective.get(groupId) ?? [])].filter((p) => people.has(p)).length;
      const visible = (ids: Set<string>) => facts.groups.filter((g) => !g.excluded && ids.has(g.externalId));
      const counted = <G extends { externalId: string }>(g: G) => ({ ...g, members: count(g.externalId) });
      const via = viaGroups(facts, id);
      const direct = new Set(facts.memberUsers.filter((e) => e.group === id).map((e) => e.member));
      const all = peopleOf(facts, new Set(via.keys()));
      const listed = (input.direct ? all.filter((p) => direct.has(p.externalId)) : all)
        .map((person) => ({ ...person, via: via.get(person.externalId) ?? null }))
        .sort(byName);
      const admin = actor.roles.includes("admin");
      const access = admin ? await deps.source.groupAccess({ externalId: id }) : null;
      return {
        ok: true as const,
        data: {
          group,
          canManage: !group.privateGroup && mayManage(actor, facts, id, before, after, effective),
          parents: visible(new Set(facts.memberGroups.filter((e) => e.member === id).map((e) => e.group))),
          contained: visible(new Set(facts.memberGroups.filter((e) => e.group === id).map((e) => e.member)))
            .filter((g) => g.externalId !== id)
            .map(counted),
          managers: {
            users: peopleOf(facts, new Set(facts.managerUsers.filter((e) => e.group === id).map((e) => e.member))),
            groups: visible(new Set(facts.managerGroups.filter((e) => e.group === id).map((e) => e.member))).map(counted),
            effective: peopleOf(facts, new Set(managersOf(facts, id, effective))).sort(byName),
          },
          members: {
            all: all.length,
            direct: all.filter((p) => direct.has(p.externalId)).length,
            first: listed.slice(0, input.limit ?? OVERVIEW_MEMBERS),
          },
          pending: await pendingForGroup(id),
          // undefined: not an administrator; null: no grants; a failed read shows as unknown, never as none
          access: access === null ? undefined : access.ok ? access.data : ("unavailable" as const),
        },
      };
    },
    pending: async (actor: GroupActor, id: string) => {
      if (!actor.roles.includes("user") && !actor.roles.includes("admin")) return fail("forbidden", "A full Cloud account is required.");
      const owner = await deps.source.externalIdOf({ account: actor.userId });
      if (!owner.ok) return fail("unavailable", owner.error.message);
      if (!owner.data.owned) return fail("not_owner", "This application does not manage the account source.");
      return { ok: true as const, data: await pendingForGroup(id) };
    },
    create: (actor: GroupActor, input: z.input<typeof CreateGroupSchema>) => {
      const parsed = CreateGroupSchema.safeParse(input);
      return parsed.success
        ? write(actor, { operation: "create", ...parsed.data })
        : Promise.resolve(fail("invalid_input", parsed.error.issues[0]?.message ?? "Invalid group."));
    },
    update: (actor: GroupActor, id: string, input: z.input<typeof UpdateGroupSchema>) => {
      const parsed = UpdateGroupSchema.safeParse(input);
      return parsed.success
        ? write(actor, { operation: "update", id, ...parsed.data })
        : Promise.resolve(fail("invalid_input", "Invalid group description."));
    },
    makePosix: (actor: GroupActor, id: string) => write(actor, { operation: "make_posix", id }),
    remove: (actor: GroupActor, id: string) => write(actor, { operation: "delete", id }),
    addMember: (actor: GroupActor, id: string, member: Relation) => write(actor, { operation: "member_add", id, member }),
    removeMember: (actor: GroupActor, id: string, member: Relation) => write(actor, { operation: "member_remove", id, member }),
    addManager: (actor: GroupActor, id: string, member: Relation) => write(actor, { operation: "manager_add", id, member }),
    removeManager: (actor: GroupActor, id: string, member: Relation) => write(actor, { operation: "manager_remove", id, member }),
  };
};

export const groupService = createGroupService();
