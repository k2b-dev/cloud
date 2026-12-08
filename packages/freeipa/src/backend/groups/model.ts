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

const append = (map: Map<string, string[]>, key: string, value: string) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

/**
 * Effective people of every visible group from one closure over the whole graph, the same sets `membersOf` returns.
 * Tarjan's algorithm finishes every component after the components it contains, so each one unions finished sets
 * only; the groups of a cycle share one set. Excluded groups bridge nothing.
 */
export const effectiveMembers = (facts: GroupFacts): Map<string, Set<string>> => {
  const visible = new Set(facts.groups.filter((g) => !g.excluded).map((g) => g.externalId));
  const children = new Map<string, string[]>();
  for (const edge of facts.memberGroups) if (visible.has(edge.group) && visible.has(edge.member)) append(children, edge.group, edge.member);
  const direct = new Map<string, string[]>();
  for (const edge of facts.memberUsers) if (visible.has(edge.group)) append(direct, edge.group, edge.member);
  const result = new Map<string, Set<string>>();
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const open = new Set<string>();
  const enter = (id: string) => {
    index.set(id, index.size);
    low.set(id, index.size - 1);
    stack.push(id);
    open.add(id);
  };
  for (const root of visible) {
    if (index.has(root)) continue;
    enter(root);
    const frames = [{ id: root, next: 0 }];
    for (let frame = frames.at(-1); frame; frame = frames.at(-1)) {
      const own = low.get(frame.id) ?? 0;
      const child = children.get(frame.id)?.[frame.next++];
      if (child !== undefined) {
        if (!index.has(child)) {
          enter(child);
          frames.push({ id: child, next: 0 });
        } else if (open.has(child)) low.set(frame.id, Math.min(own, index.get(child) ?? own));
        continue;
      }
      frames.pop();
      const parent = frames.at(-1);
      if (parent) low.set(parent.id, Math.min(low.get(parent.id) ?? 0, own));
      if (own !== index.get(frame.id)) continue;
      const component: string[] = [];
      let member: string | undefined;
      do {
        member = stack.pop();
        if (member === undefined) break;
        open.delete(member);
        component.push(member);
      } while (member !== frame.id);
      const people = new Set<string>();
      for (const group of component) {
        for (const person of direct.get(group) ?? []) people.add(person);
        for (const inner of children.get(group) ?? []) for (const person of result.get(inner) ?? []) people.add(person);
      }
      for (const group of component) result.set(group, people);
    }
  }
  return result;
};

/** Pass `members` from `effectiveMembers` when one request checks many groups; it is computed otherwise. */
export const managersOf = (facts: GroupFacts, id: string, members = effectiveMembers(facts)): string[] => {
  if (!facts.groups.some((g) => g.externalId === id && !g.excluded)) return [];
  return [
    ...new Set([
      ...facts.managerUsers.filter((e) => e.group === id).map((e) => e.member),
      ...facts.managerGroups.filter((e) => e.group === id).flatMap((e) => [...(members.get(e.member) ?? [])]),
    ]),
  ].sort();
};

export type GroupRef = { externalId: string; handle: string };

/**
 * Every effective member of `id` with the contained group that lists the person directly and lies nearest to `id`
 * (fewest nesting steps, then handle); `null` for a direct member. Excluded groups bridge nothing.
 */
export const viaGroups = (facts: GroupFacts, id: string): Map<string, GroupRef | null> => {
  const visible = new Map(facts.groups.filter((g) => !g.excluded).map((g) => [g.externalId, g.handle]));
  const via = new Map<string, GroupRef | null>();
  if (!visible.has(id)) return via;
  const children = new Map<string, string[]>();
  for (const edge of facts.memberGroups) if (visible.has(edge.group) && visible.has(edge.member)) append(children, edge.group, edge.member);
  const direct = new Map<string, string[]>();
  for (const edge of facts.memberUsers) if (visible.has(edge.group)) append(direct, edge.group, edge.member);
  for (const person of direct.get(id) ?? []) via.set(person, null);
  const seen = new Set([id]);
  let level = [id];
  while (level.length) {
    const next: GroupRef[] = [];
    for (const group of level)
      for (const child of children.get(group) ?? [])
        if (!seen.has(child)) {
          seen.add(child);
          next.push({ externalId: child, handle: visible.get(child) ?? child });
        }
    next.sort((a, b) => (a.handle === b.handle ? (a.externalId < b.externalId ? -1 : 1) : a.handle < b.handle ? -1 : 1));
    for (const group of next) for (const person of direct.get(group.externalId) ?? []) if (!via.has(person)) via.set(person, group);
    level = next.map((group) => group.externalId);
  }
  return via;
};

/** Directory people in the facts' handle order. The name comes from the stored account snapshot; out-of-scope people have none. */
export const peopleOf = (facts: DirectoryFacts, ids?: ReadonlySet<string>) => {
  const names = new Map(facts.accounts.map((account) => [account.externalId, account.displayName || null]));
  return facts.users
    .filter((user) => !ids || ids.has(user.externalId))
    .map((user) => ({ externalId: user.externalId, handle: user.handle, displayName: names.get(user.externalId) ?? null }));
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
