import type { AccessEntry, PermissionLevel, Principal, ServiceAccountAccess, ServiceAccountOwnerWord } from "../contracts/shared";
import { isManagerEntry } from "./managers";
import type { GrantableLevel } from "./permission-levels";
import { principalKey } from "./principal-key";

/**
 * A level as the dialog offers it: the permission and, for a grant on part of the resource, its scope. A stored
 * denial keeps `none`, so the rules that let a denial shadow other rows see it; the dialog never offers it.
 */
export type DraftLevel = { permission: PermissionLevel; scope?: string };

/** Display facts the server returns with an entry, kept for a principal that is only in the draft. */
export type DraftDisplay = {
  displayName: string;
  groupLabel?: string;
  avatarHash?: string | null;
  serviceAccountOwner?: ServiceAccountOwnerWord;
  serviceAccountAccess?: ServiceAccountAccess;
  /** The server's line under a service account's name, such as "Service account of a mailbox". */
  serviceAccountDescription?: string;
  /** Where the name of a service account leads, when the server offers it to this viewer. */
  serviceAccountHref?: string;
  /** An app looks after the service account, such as that of an agent. */
  serviceAccountManagedByApp?: true;
  /** The person who owns the service account. */
  serviceAccountOwnerName?: string;
};

/** A proposed grant, never a stored entry. Only the dialog's Save applies it. */
export type PendingAccessEntry = {
  principal: Principal;
  permission: GrantableLevel;
  scope?: string;
  display: DraftDisplay;
};

/** A row the dialog shows: a stored entry with its pending change, or a principal only the draft adds. */
export type DraftRow = {
  /**
   * One per row: a stored row by its entry, so a principal with both a grant and a denial keeps two rows; an added row
   * by its principal, which the draft adds once.
   */
  key: string;
  /** The stored entry; absent for a principal the draft adds. */
  entry?: AccessEntry;
  principal: Principal;
  display: DraftDisplay;
  /** What the row will have after saving; `null` when the draft removes it. */
  next: DraftLevel | null;
  /** What the row has now; `null` for an added row. */
  previous: DraftLevel | null;
  /** The stored entry gives no access now, and the draft adds its service account again. */
  renewed?: true;
};

export type DraftChange =
  | { kind: "add"; row: DraftRow; level: DraftLevel }
  | { kind: "renew"; row: DraftRow; level: DraftLevel }
  | { kind: "change"; row: DraftRow; from: DraftLevel; to: DraftLevel }
  | { kind: "remove"; row: DraftRow; from: DraftLevel };

/**
 * What the dialog has decided but not saved. Nothing applies before saving: the stored entries stay the base, and
 * each row records only how it differs. Saving moves applied changes into the base one by one, so a failure keeps
 * exactly the changes that are still open.
 */
export type AccessDraft = {
  base: readonly AccessEntry[];
  levels: ReadonlyMap<string, DraftLevel>;
  removed: ReadonlySet<string>;
  /** Entries at rest whose service account is added again. */
  renewed: ReadonlySet<string>;
  /** A new row's key stays stable when its level or scope changes. */
  added: readonly { key: string; principal: Principal; display: DraftDisplay; level: DraftLevel }[];
};

const sameLevel = (a: DraftLevel | null, b: DraftLevel | null) => a?.permission === b?.permission && a?.scope === b?.scope;
const levelOf = (entry: AccessEntry): DraftLevel => ({ permission: entry.permission, ...(entry.scope ? { scope: entry.scope } : {}) });
const storedKey = (entry: AccessEntry) => `e:${entry.id}`;
const addedKey = (principal: Principal, scope?: string) => `n:${principalKey(principal)}${scope ? `:${scope}` : ""}`;

export const emptyDraft = (base: readonly AccessEntry[]): AccessDraft => ({
  base,
  levels: new Map(),
  removed: new Set(),
  renewed: new Set(),
  added: [],
});

/** Seed once over the authoritative baseline: same principal/scope merges, stronger grants are never lowered. */
export const seedAccessDraft = (base: readonly AccessEntry[], pending: readonly PendingAccessEntry[]): AccessDraft => {
  let draft = emptyDraft(base);
  for (const entry of pending) {
    // A server proposal never reverses a deliberate stored denial, even if a separate grant exists.
    if (
      base.some(
        (stored) =>
          principalKey(stored.principal) === principalKey(entry.principal) && stored.scope === entry.scope && stored.permission === "none",
      )
    )
      continue;
    const matches = draftRows(draft).filter(
      (row) => principalKey(row.principal) === principalKey(entry.principal) && row.next?.scope === entry.scope,
    );
    if (matches.some((row) => row.next && strength[row.next.permission] >= strength[entry.permission])) continue;
    const row = matches[0];
    const level = { permission: entry.permission, ...(entry.scope ? { scope: entry.scope } : {}) };
    draft = row
      ? setLevel(draft, row, level)
      : {
          ...draft,
          added: [
            ...draft.added,
            { key: addedKey(entry.principal, entry.scope), principal: entry.principal, display: entry.display, level },
          ],
        };
  }
  return draft;
};

/** Every row in the order the person sees it: stored entries first, then the ones the draft adds. */
export const draftRows = (draft: AccessDraft): DraftRow[] => [
  ...draft.base.map((entry) => {
    const previous = levelOf(entry);
    return {
      key: storedKey(entry),
      entry,
      principal: entry.principal,
      display: {
        displayName: entry.displayName ?? "",
        groupLabel: entry.groupLabel,
        avatarHash: entry.avatarHash,
        serviceAccountOwner: entry.serviceAccountOwner,
        serviceAccountAccess: entry.serviceAccountAccess,
        serviceAccountDescription: entry.serviceAccountDescription,
        serviceAccountHref: entry.serviceAccountHref,
        serviceAccountManagedByApp: entry.serviceAccountManagedByApp,
        serviceAccountOwnerName: entry.serviceAccountOwnerName,
      },
      previous,
      next: draft.removed.has(entry.id) ? null : (draft.levels.get(entry.id) ?? previous),
      ...(draft.renewed.has(entry.id) ? { renewed: true as const } : {}),
    };
  }),
  ...draft.added.map((added) => ({
    key: added.key,
    principal: added.principal,
    display: added.display,
    previous: null,
    next: added.level,
  })),
];

export const draftChanges = (draft: AccessDraft): DraftChange[] =>
  draftRows(draft).flatMap((row): DraftChange[] => {
    if (!row.previous) return row.next ? [{ kind: "add", row, level: row.next }] : [];
    if (!row.next) return [{ kind: "remove", row, from: row.previous }];
    if (row.renewed) return [{ kind: "renew", row, level: row.next }];
    return sameLevel(row.previous, row.next) ? [] : [{ kind: "change", row, from: row.previous, to: row.next }];
  });

/** The entries as they would be after saving, for the rule that one entry must keep managing the resource. */
const resultEntries = (draft: AccessDraft): AccessEntry[] =>
  draftRows(draft).flatMap((row) =>
    row.next
      ? [
          {
            id: row.key,
            principal: row.principal,
            permission: row.next.permission,
            ...(row.next.scope ? { scope: row.next.scope } : {}),
            createdAt: row.entry?.createdAt ?? "",
            serviceAccountOwner: row.display.serviceAccountOwner,
            serviceAccountAccess: row.display.serviceAccountAccess,
          },
        ]
      : [],
  );

/** How many entries manage the resource after saving, counted as the resource's rules count them. */
export const managerCount = (
  draft: AccessDraft,
  effective: (entries: readonly AccessEntry[]) => readonly AccessEntry[] = (entries) => entries,
): number => effective(resultEntries(draft)).filter((entry) => !entry.scope && isManagerEntry(entry)).length;

/** Keys of every row that manages the resource after saving, counted as the resource's rules count them. */
export const managerKeys = (
  draft: AccessDraft,
  effective: (entries: readonly AccessEntry[]) => readonly AccessEntry[] = (entries) => entries,
): Set<string> =>
  new Set(
    effective(resultEntries(draft))
      .filter((entry) => !entry.scope && isManagerEntry(entry))
      .map((entry) => entry.id),
  );

/** Keys of rows that are the only manager after saving: they cannot lose Manage or be removed. */
export const lastManagerKeys = (
  draft: AccessDraft,
  effective: (entries: readonly AccessEntry[]) => readonly AccessEntry[] = (entries) => entries,
): Set<string> => {
  const managers = effective(resultEntries(draft)).filter((entry) => !entry.scope && isManagerEntry(entry));
  return new Set(managers.length === 1 ? [managers[0]!.id] : []);
};

export const setLevel = (draft: AccessDraft, row: DraftRow, level: DraftLevel): AccessDraft => {
  if (!row.entry)
    return {
      ...draft,
      added: draft.added.map((added) => (added.key === row.key ? { ...added, level } : added)),
    };
  const levels = new Map(draft.levels);
  if (sameLevel(levelOf(row.entry), level)) levels.delete(row.entry.id);
  else levels.set(row.entry.id, level);
  const removed = new Set(draft.removed);
  removed.delete(row.entry.id);
  return { ...draft, levels, removed };
};

export const addPrincipal = (draft: AccessDraft, principal: Principal, display: DraftDisplay, level: DraftLevel): AccessDraft => {
  const key = principalKey(principal);
  const stored = draft.base.find((entry) => principalKey(entry.principal) === key);
  // Adding a principal the draft removes brings its stored row back with the chosen level, and one at rest counts again.
  if (stored) {
    const row = draftRows(draft).find((row) => row.entry?.id === stored.id)!;
    return stored.atRest ? renewRow(draft, row, level) : setLevel(draft, row, level);
  }
  if (draft.added.some((added) => principalKey(added.principal) === key)) return draft;
  return { ...draft, added: [...draft.added, { key: addedKey(principal), principal, display, level }] };
};

/** Adds the service account of an entry at rest again. Saving sends it as a grant, and the server renews the entry. */
export const renewRow = (draft: AccessDraft, row: DraftRow, level: DraftLevel): AccessDraft =>
  row.entry?.atRest ? { ...setLevel(draft, row, level), renewed: new Set([...draft.renewed, row.entry.id]) } : draft;

const without = (ids: ReadonlySet<string>, id: string): ReadonlySet<string> => new Set([...ids].filter((each) => each !== id));

export const removeRow = (draft: AccessDraft, row: DraftRow): AccessDraft => {
  if (!row.entry) return { ...draft, added: draft.added.filter((added) => added.key !== row.key) };
  const removed = new Set(draft.removed);
  removed.add(row.entry.id);
  const levels = new Map(draft.levels);
  levels.delete(row.entry.id);
  return { ...draft, removed, levels, renewed: without(draft.renewed, row.entry.id) };
};

/** Undo the pending change of one row. */
export const restoreRow = (draft: AccessDraft, row: DraftRow): AccessDraft => {
  if (!row.entry) return removeRow(draft, row);
  const levels = new Map(draft.levels);
  levels.delete(row.entry.id);
  return { ...draft, removed: without(draft.removed, row.entry.id), levels, renewed: without(draft.renewed, row.entry.id) };
};

/** The draft after one change was saved: the change moves into the base and leaves the open changes. */
export const applied = (draft: AccessDraft, change: DraftChange, saved?: AccessEntry): AccessDraft => {
  if (change.kind === "add") {
    if (!saved) return draft;
    return {
      ...draft,
      base: [...draft.base, saved],
      added: draft.added.filter((added) => added.key !== change.row.key),
    };
  }
  const id = change.row.entry!.id;
  const levels = new Map(draft.levels);
  levels.delete(id);
  const base =
    change.kind === "remove"
      ? draft.base.filter((entry) => entry.id !== id)
      : draft.base.map((entry) => {
          if (entry.id !== id) return entry;
          // the server says what a renewed entry is now
          if (change.kind === "renew") return saved ?? entry;
          const { scope: _previous, ...rest } = entry;
          return { ...rest, permission: change.to.permission, ...(change.to.scope ? { scope: change.to.scope } : {}) };
        });
  return { base, levels, removed: without(draft.removed, id), renewed: without(draft.renewed, id), added: draft.added };
};

const strength: Record<PermissionLevel, number> = { none: 0, read: 1, write: 2, admin: 3 };

/**
 * Saving order: new grants first, then whatever widens access (raised levels and removed denials), then lowered
 * levels, then removals, so a handover of Manage gives the new manager Manage before the old one steps down and the
 * resource never passes through no manager. The accounts of persons come last: such a grant counts only while the entry
 * counts through which its person manages here, and the same save can lower or remove that entry. They never manage, so
 * no handover waits for them.
 */
const SAVE_ORDER = ["grant", "widen", "lower", "remove", "grant-own"] as const;
const saveStep = (change: DraftChange): (typeof SAVE_ORDER)[number] => {
  if (change.kind === "add" || change.kind === "renew")
    return change.row.display.serviceAccountOwnerName === undefined ? "grant" : "grant-own";
  if (change.kind === "remove") return change.from.permission === "none" ? "widen" : "remove";
  return strength[change.to.permission] > strength[change.from.permission] ? "widen" : "lower";
};
export const saveOrder = (changes: readonly DraftChange[]): DraftChange[] =>
  [...changes].sort((a, b) => SAVE_ORDER.indexOf(saveStep(a)) - SAVE_ORDER.indexOf(saveStep(b)));

/** Whether a change may take access away: every one that does not widen it, such as another scope at the same level. */
export const takesAccess = (change: DraftChange): boolean => ["lower", "remove"].includes(saveStep(change));

/** Whether a refusal of this change keeps the ones back that take access away. An own account goes after them. */
export const holdsBack = (change: DraftChange): boolean => ["grant", "widen"].includes(saveStep(change));

/**
 * Whether a change waits because `open` was not saved. Nobody loses access while new access is missing. And an own account
 * gets no access while a change is open that takes access away, because its grant can rest on exactly that entry.
 */
export const waitsFor = (change: DraftChange, open: DraftChange): boolean =>
  takesAccess(change) ? holdsBack(open) : saveStep(change) === "grant-own" && takesAccess(open);
