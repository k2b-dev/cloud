import { SourceHandleSchema } from "@k2b/cloud/contracts";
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
  /** Accounts with a stored snapshot (in scope), with only the name the screens show. */
  accounts: { externalId: string; displayName: string | null }[];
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
export const effectiveMembers = (facts: GroupFacts): ReadonlyMap<string, ReadonlySet<string>> => {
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

/** Pass `members` from `effectiveMembers` when one request checks many groups; one group traverses only its manager groups. */
export const managersOf = (facts: GroupFacts, id: string, members?: ReadonlyMap<string, ReadonlySet<string>>): string[] => {
  if (!facts.groups.some((g) => g.externalId === id && !g.excluded)) return [];
  return [
    ...new Set([
      ...facts.managerUsers.filter((e) => e.group === id).map((e) => e.member),
      ...facts.managerGroups
        .filter((e) => e.group === id)
        .flatMap((e) => (members ? [...(members.get(e.member) ?? [])] : membersOf(facts, e.member))),
    ]),
  ].sort();
};

export type GroupRef = { externalId: string; handle: string };

const byHandle = (a: GroupRef, b: GroupRef) =>
  a.handle === b.handle ? (a.externalId < b.externalId ? -1 : 1) : a.handle < b.handle ? -1 : 1;

/**
 * Every effective member of `id` with the group directly inside `id` through which the person belongs: the first step
 * of the shortest nesting path, then the first handle; `null` for a direct member. Excluded groups bridge nothing.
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
  // Each level is ordered by its first step, so the first path to reach a group or person has the first handle.
  let level = [...new Set(children.get(id))]
    .filter((child) => child !== id)
    .map((child) => ({ id: child, step: { externalId: child, handle: visible.get(child) ?? child } }))
    .sort((a, b) => byHandle(a.step, b.step));
  for (const entry of level) seen.add(entry.id);
  while (level.length) {
    for (const entry of level) for (const person of direct.get(entry.id) ?? []) if (!via.has(person)) via.set(person, entry.step);
    const next: typeof level = [];
    for (const entry of level)
      for (const child of children.get(entry.id) ?? [])
        if (!seen.has(child)) {
          seen.add(child);
          next.push({ id: child, step: entry.step });
        }
    level = next;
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
export const membershipReader = (facts: GroupFacts, full = false) => {
  // Indexes are built once, so a change that touches many accounts walks only each account's own ancestors.
  const visible = new Set(facts.groups.filter((g) => full || !g.excluded).map((g) => g.externalId));
  const parents = new Map<string, string[]>();
  for (const edge of facts.memberGroups) append(parents, edge.member, edge.group);
  const direct = new Map<string, string[]>();
  for (const edge of facts.memberUsers) append(direct, edge.member, edge.group);
  const carried = new Set(facts.groups.filter((g) => full || SourceHandleSchema.safeParse(g.handle).success).map((g) => g.externalId));
  return (account: string): string[] => {
    const seen = new Set<string>();
    const todo = [...(direct.get(account) ?? [])];
    while (todo.length) {
      const next = todo.pop();
      if (!next || seen.has(next) || !visible.has(next)) continue;
      seen.add(next);
      todo.push(...(parents.get(next) ?? []));
    }
    return [...seen].filter((id) => carried.has(id)).sort();
  };
};

export const membershipsOf = (facts: GroupFacts, account: string, full = false): string[] => membershipReader(facts, full)(account);

/** Scope, profile and administrator claims use the complete graph, just as a full directory snapshot does. */
export const accountClassifier = (facts: GroupFacts, scope: SnapshotScope) => {
  const memberships = membershipReader(facts, true);
  const handleOf = new Map(facts.groups.map((group) => [group.externalId, group.handle]));
  return (account: string) => {
    const handles = new Set(memberships(account).map((id) => handleOf.get(id)));
    return {
      inScope: scope.baseGroups.some((group) => handles.has(group)),
      profile: scope.realmGroups.some((group) => handles.has(group)) ? "user" : "guest",
      admin: scope.adminGroups.some((group) => handles.has(group)),
    };
  };
};
