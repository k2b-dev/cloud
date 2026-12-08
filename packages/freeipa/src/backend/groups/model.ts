import { type SourceAccount, SourceHandleSchema } from "@k2b/cloud/contracts";
import type { GroupFacts, SnapshotScope } from "../accounts/snapshot";

export type GroupActor = { userId: string; roles: readonly string[] };
export type Relation = { kind: "user" | "group"; externalId: string };
export type GroupChange =
  | { operation: "create"; handle: string; description: string; posix: boolean }
  | { operation: "update"; id: string; description: string }
  | { operation: "make_posix" | "delete"; id: string }
  | { operation: "member_add" | "member_remove" | "manager_add" | "manager_remove"; id: string; member: Relation };

export type DirectoryFacts = GroupFacts & {
  generation: number | null;
  version: string;
  ready: boolean;
  syncDue: boolean;
  accounts: SourceAccount[];
  users: { externalId: string; handle: string }[];
};

/** Cycles terminate at the first repeat. Full traversal is for scope/admin safety; excluded groups bridge no grants. */
export const containedGroups = (facts: GroupFacts, id: string, full = false): string[] => {
  const visible = new Set(facts.groups.filter((g) => full || !g.excluded).map((g) => g.externalId));
  const children = new Map<string, string[]>();
  for (const edge of facts.memberGroups) {
    const list = children.get(edge.group) ?? [];
    list.push(edge.member);
    children.set(edge.group, list);
  }
  const seen = new Set<string>();
  const todo = [id];
  while (todo.length) {
    const next = todo.pop();
    if (!next || seen.has(next) || !visible.has(next)) continue;
    seen.add(next);
    todo.push(...(children.get(next) ?? []));
  }
  return [...seen].sort();
};

export const membersOf = (facts: GroupFacts, id: string, full = false): string[] => {
  const groups = new Set(containedGroups(facts, id, full));
  return [...new Set(facts.memberUsers.filter((edge) => groups.has(edge.group)).map((edge) => edge.member))].sort();
};

export const managersOf = (facts: GroupFacts, id: string): string[] => {
  if (!facts.groups.some((g) => g.externalId === id && !g.excluded)) return [];
  return [
    ...new Set([
      ...facts.managerUsers.filter((e) => e.group === id).map((e) => e.member),
      ...facts.managerGroups.filter((e) => e.group === id).flatMap((e) => membersOf(facts, e.member)),
    ]),
  ].sort();
};

/** Removals guard everyone in the full subtree, including another surviving path and excluded bridges. */
export const affectedAccounts = (facts: GroupFacts, change: GroupChange): string[] => {
  if (change.operation === "delete") return membersOf(facts, change.id, true);
  if (change.operation !== "member_add" && change.operation !== "member_remove") return [];
  return change.member.kind === "user" ? [change.member.externalId] : membersOf(facts, change.member.externalId, true);
};

export const isRemoval = (change: GroupChange) => change.operation === "delete" || change.operation === "member_remove";
export const managerMayWrite = (change: GroupChange) => change.operation === "member_add" || change.operation === "member_remove";

/**
 * The complete flat source memberships Core carries, never a partial list. A group whose name Core cannot carry still
 * bridges, as in the snapshot, but is never listed; `full` lists every group of the complete graph.
 */
export const membershipsOf = (facts: GroupFacts, account: string, full = false): string[] => {
  const visible = new Set(facts.groups.filter((g) => full || !g.excluded).map((g) => g.externalId));
  const parents = new Map<string, string[]>();
  for (const edge of facts.memberGroups) {
    const list = parents.get(edge.member) ?? [];
    list.push(edge.group);
    parents.set(edge.member, list);
  }
  const seen = new Set<string>();
  const todo = facts.memberUsers.filter((e) => e.member === account).map((e) => e.group);
  while (todo.length) {
    const next = todo.pop();
    if (!next || seen.has(next) || !visible.has(next)) continue;
    seen.add(next);
    todo.push(...(parents.get(next) ?? []));
  }
  const carried = new Set(facts.groups.filter((g) => full || SourceHandleSchema.safeParse(g.handle).success).map((g) => g.externalId));
  return [...seen].filter((id) => carried.has(id)).sort();
};

/** Scope, profile and administrator claims use the complete graph, just as a full directory snapshot does. */
export const accountClassification = (facts: GroupFacts, account: string, scope: SnapshotScope) => {
  const ids = new Set(membershipsOf(facts, account, true));
  const handles = new Set(facts.groups.filter((group) => ids.has(group.externalId)).map((group) => group.handle));
  return {
    inScope: scope.baseGroups.some((group) => handles.has(group)),
    profile: scope.realmGroups.some((group) => handles.has(group)) ? "user" : "guest",
    admin: scope.adminGroups.some((group) => handles.has(group)),
  };
};
