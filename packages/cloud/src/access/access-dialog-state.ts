import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { AccessEntry, Principal } from "../contracts/shared";
import { readShellData } from "../ssr/shell-data";
import type { AccessDialogProps, FoundServiceAccount } from "./AccessDialog";
import { accessDialogMessages } from "./access-dialog-messages";
import {
  type AccessDraft,
  addPrincipal,
  applied,
  type DraftChange,
  type DraftDisplay,
  type DraftLevel,
  type DraftRow,
  draftChanges,
  draftRows,
  emptyDraft,
  lastManagerKeys,
  managerCount,
  managerKeys,
  removeRow,
  renewRow,
  restoreRow,
  saveOrder,
  seedAccessDraft,
  setLevel,
  takesAccess,
  waitsFor,
} from "./access-draft";
import { accessMessages } from "./messages";
import { type OwnAccount, ownAccountsAmong } from "./own-accounts";
import { levelKey, type ResolvedLevel, resolveAllowedLevels } from "./permission-levels";
import { principalKey } from "./principal-key";
import { principalLabel } from "./principal-label";
import { type AccountFacts, cannotManage, isCodeAccount, ownerAndPauseLine, serviceAccountWord } from "./service-account-kind";
import { serviceAccountLine } from "./service-account-line";
import { findTargetServiceAccount } from "./service-account-lookup";

export const generalPrincipal = (principal: Principal) => principal.type === "authenticated" || principal.type === "public";
/** The directory the search reads; it answers only with what the viewer may see. */
const DIRECTORY = "/api/accounts/entities";
/** The most entries one directory page returns. */
const DIRECTORY_PAGE = 100;
type DirectoryPage = {
  items: { kind: string; user?: { id: string; mail: string | null } }[];
  pagination?: { total: number };
};
/** One directory page, or `null` when the directory refuses or answers in another shape. */
const readDirectory = async (params: Record<string, string>, signal: AbortSignal): Promise<DirectoryPage | null> => {
  try {
    const response = await fetch(`${DIRECTORY}?${new URLSearchParams(params)}`, { signal, credentials: "same-origin" });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null && Array.isArray((body as DirectoryPage).items) ? (body as DirectoryPage) : null;
  } catch {
    return null;
  }
};

/** A question the dialog asks before something that takes access away or drops changes; resolves `true` to go on. */
/** Taking access away and discarding changes are the only questions, so both ask in red. */
export type AccessQuestion = { title: string; body: string; confirm: string; cancel: string; danger: true };

/** One line of "What changes": the name, what happens to it, and a further sentence where one matters. */
export type AccessChange = {
  tone: "add" | "remove" | "change" | "neutral" | "warning";
  icon?: "world" | "building";
  name: string;
  /** Follows the name directly, such as " gains Edit" or ": View → Edit". */
  text: string;
  detail?: string;
};

/** Why a change was not saved. `held`: it was never sent, because it waits for another one that is open. */
type Refusal = { change: DraftChange; reason: string; held?: boolean };

/** The mark of a row that changed: new, removed, or its level before. */
export type AccessMark = { tone: "ok" | "bad" | "warn"; label: string };

/**
 * The state and rules of the access dialog, shared by its v1 and v2 looks: the draft over the stored entries, loading,
 * the directory's e-mails and count, levels, the last-manager rule, "What changes", and saving in order after asking.
 * A look draws it; it never decides access itself.
 */
export function createAccessDialogState(
  props: AccessDialogProps,
  locale: () => string,
  ask: (question: AccessQuestion) => Promise<boolean | undefined>,
  close: (saved: boolean) => void,
) {
  const t = () => accessDialogMessages.resolve([locale()]).t;
  const access = () => accessMessages.resolve([locale()]).t;
  const canEdit = () => props.canEdit !== false;
  const levels = (principal: Principal): ResolvedLevel[] =>
    resolveAllowedLevels(typeof props.allowedLevels === "function" ? props.allowedLevels(principal) : props.allowedLevels, access());
  const levelsFor = (principal: Principal, account: AccountFacts): ResolvedLevel[] =>
    cannotManage(account) ? levels(principal).filter((level) => level.level !== "admin") : levels(principal);
  const seed = (entries: readonly AccessEntry[]) =>
    seedAccessDraft(
      entries,
      canEdit()
        ? (props.pendingEntries ?? []).filter((entry) =>
            levelsFor(entry.principal, entry.display).some((option) => option.level === entry.permission && option.scope === entry.scope),
          )
        : [],
    );
  const findServiceAccount = createMemo(() => {
    const target = props.target;
    return (
      props.findServiceAccount ??
      (target ? (handle: string, signal: AbortSignal) => findTargetServiceAccount(target, handle, signal) : undefined)
    );
  });
  // What was stored when the dialog started; a save makes the draft's base a new list.
  let baseline: readonly AccessEntry[] = props.initialEntries ?? [];
  const [draft, setDraft] = createSignal<AccessDraft>(
    props.initialEntries === undefined && props.loadEntries ? seedAccessDraft(baseline, []) : seed(baseline),
  );
  const [loadState, setLoadState] = createSignal<"ready" | "loading" | "failed">(
    props.initialEntries === undefined && props.loadEntries ? "loading" : "ready",
  );
  const loading = () => loadState() !== "ready";
  let loadAbort: AbortController | undefined;
  const load = async () => {
    const read = props.loadEntries;
    if (!read) return;
    loadAbort?.abort();
    const controller = new AbortController();
    loadAbort = controller;
    setLoadState("loading");
    try {
      const entries = await read(controller.signal);
      if (controller.signal.aborted) return;
      baseline = entries;
      setDraft(seed(entries));
      setLoadState("ready");
    } catch {
      if (!controller.signal.aborted) setLoadState("failed");
    }
  };
  if (loadState() === "loading") void load();
  onCleanup(() => loadAbort?.abort());
  const [saving, setSaving] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [failure, setFailure] = createSignal<string>();
  /** Why a change was not saved, by its row, for as long as the row still asks for the same. */
  const [refusals, setRefusals] = createSignal<ReadonlyMap<string, Refusal>>(new Map());
  const openRefusal = (row: DraftRow): Refusal | undefined => {
    const refused = refusals().get(row.key);
    const next = refused?.change.row.next;
    return refused && next?.permission === row.next?.permission && next?.scope === row.next?.scope && mark(row) ? refused : undefined;
  };
  /** A change that was held back is free again once nothing is open any more that it waited for. */
  const refusal = (row: DraftRow): string | undefined => {
    const refused = openRefusal(row);
    if (!refused?.held) return refused?.reason;
    const waits = rows().some((other) => {
      const open = openRefusal(other);
      return open && waitsFor(refused.change, open.change) && refusal(other) !== undefined;
    });
    return waits ? refused.reason : undefined;
  };
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  const rows = createMemo(() => draftRows(draft()));

  // ── Directory ─────────────────────────────────────────────────────────
  // Each person's e-mail and the number of signed-in people come from the directory the search uses, so the dialog
  // shows only what the viewer may see there. Until they arrive, or when the directory refuses, a row names its kind
  // and General speaks of everyone with an account; neither changes a row's size.
  const [mails, setMails] = createSignal<ReadonlyMap<string, string>>(new Map());
  const [signedInCount, setSignedInCount] = createSignal<number>();
  const directory = new AbortController();
  onCleanup(() => directory.abort());
  const asked = new Set<string>();
  createEffect(() => {
    if (loading()) return;
    const ids = rows().flatMap((row) => (row.principal.type === "user" && !asked.has(row.principal.userId) ? [row.principal.userId] : []));
    if (ids.length === 0) return;
    for (const id of ids) asked.add(id);
    // One page after the other, so a long list never sends a burst of requests.
    void (async () => {
      for (let start = 0; start < ids.length; start += DIRECTORY_PAGE) {
        const page = ids.slice(start, start + DIRECTORY_PAGE);
        const result = await readDirectory({ kinds: "user", user_ids: page.join(","), per_page: String(page.length) }, directory.signal);
        if (!result) return;
        const found = result.items.flatMap((item) =>
          typeof item?.user?.id === "string" && typeof item.user.mail === "string" ? [[item.user.id, item.user.mail] as const] : [],
        );
        if (found.length > 0) setMails((current) => new Map([...current, ...found]));
      }
    })();
  });
  // Which service accounts belong to the viewer. An entry names its owner, but two people can have one name. Until the
  // answer is there, and when the directory refuses, a row names the owner only.
  const [yours, setYours] = createSignal<ReadonlyMap<string, { active: boolean }>>(new Map());
  const addYours = (accounts: readonly { id: string; active: boolean }[]) =>
    setYours((current) => new Map([...current, ...accounts.map((account) => [account.id, account] as const)]));
  const accountId = (row: DraftRow) => (row.principal.type === "service_account" ? row.principal.serviceAccountId : undefined);
  const isYours = (row: DraftRow) => yours().has(accountId(row) ?? "");
  const askedAccounts = new Set<string>();
  createEffect(() => {
    if (loading()) return;
    const ids = rows().flatMap((row) => {
      const id = row.display.serviceAccountOwnerName === undefined ? undefined : accountId(row);
      return id && !askedAccounts.has(id) ? [id] : [];
    });
    if (ids.length === 0) return;
    for (const id of ids) askedAccounts.add(id);
    void ownAccountsAmong(ids, directory.signal).then(addYours, () => {
      // The next change of the list asks again.
      for (const id of ids) askedAccounts.delete(id);
    });
  });
  // The directory counts the people the viewer may see; a guest sees only themselves, so read-only viewers get no number.
  if (props.allowAuthenticated !== false && canEdit())
    void readDirectory({ kinds: "user", per_page: "1" }, directory.signal).then((result) => {
      const total = result?.pagination?.total;
      if (typeof total === "number") setSignedInCount(total);
    });
  const changes = createMemo(() => draftChanges(draft()));
  const lastManagers = createMemo(() => lastManagerKeys(draft(), props.effectiveEntries));
  const rowLevels = (row: DraftRow) => levelsFor(row.principal, { ...row.display, permission: row.previous?.permission });
  const manageLabel = (principal: Principal) => levels(principal).find((level) => level.level === "admin")?.label ?? access().manage;
  const levelLabel = (principal: Principal, level: DraftLevel | null) =>
    !level
      ? ""
      : level.permission === "none"
        ? access().noAccess
        : (levels(principal).find((option) => option.key === levelKey(level.permission, level.scope))?.label ?? level.permission);
  /**
   * The level a new row starts with: the first the resource offers, with its scope. An account that never manages
   * starts with Edit where the resource offers it, as in the approved mockup: a program usually writes. An agent starts
   * with the first level, like a person: everybody who may use it gets the same through it.
   */
  const firstLevel = (principal: Principal, account: AccountFacts = {}): DraftLevel => {
    const options = levelsFor(principal, account);
    const writes = cannotManage(account) && !account.serviceAccountManagedByApp;
    const option = (writes && options.find((candidate) => candidate.level === "write" && !candidate.scope)) || options[0];
    return option ? { permission: option.level, ...(option.scope ? { scope: option.scope } : {}) } : { permission: "read" };
  };
  const nameOf = (row: DraftRow) =>
    row.principal.type === "authenticated"
      ? t().signedInLabel
      : row.principal.type === "public"
        ? t().publicLabel
        : principalLabel(
            {
              principal: row.principal,
              displayName: row.display.displayName || undefined,
              groupLabel: row.display.groupLabel,
            },
            locale(),
          );

  /**
   * The row a General switch controls. A stored denial wins, because it shuts the audience out whatever else is
   * stored; any further entry of that audience shows in the list, where it can be seen and removed.
   */
  const generalRow = (type: "authenticated" | "public") => {
    const matching = rows().filter((row) => row.principal.type === type);
    return matching.find((row) => row.previous?.permission === "none") ?? matching[0];
  };
  const isGeneralSwitch = (row: DraftRow) =>
    (row.principal.type === "authenticated" || row.principal.type === "public") && generalRow(row.principal.type)?.key === row.key;
  const peopleRows = () => rows().filter((row) => !isCodeAccount(row.display) && !isGeneralSwitch(row));
  const objectAccountRows = () => rows().filter((row) => isCodeAccount(row.display));
  /** In read-only mode, who can change access: the people and groups that manage it, by name. */
  const readOnlyLine = () => {
    // The same managers the last-manager rule counts: unscoped, and not shadowed by a denial.
    const managing = managerKeys(draft(), props.effectiveEntries);
    const names = rows()
      .filter((row) => managing.has(row.key) && (row.principal.type === "user" || row.principal.type === "group"))
      .map((row) => nameOf(row));
    return names.length > 0
      ? t().readOnlyManagers({ names: new Intl.ListFormat(locale(), { type: "conjunction" }).format(names) })
      : t().readOnly;
  };
  const showGeneral = () =>
    props.ownAccounts !== "only" &&
    (props.allowAuthenticated !== false || props.allowPublic === true || rows().some((row) => generalPrincipal(row.principal)));
  /** Read-only, the section shows only who is listed: no controls and no empty section. */
  const canAddObjectAccounts = () => findServiceAccount() !== undefined && canEdit() && props.ownAccounts !== "only";
  const showObjectAccounts = () => canAddObjectAccounts() || objectAccountRows().length > 0;

  const edit = (next: (current: AccessDraft) => AccessDraft) => {
    if (!canEdit() || saving()) return;
    setFailed(false);
    setDraft(next);
  };

  // A role shown in a long-lived settings draft can change in another session. Before writing,
  // compare the grants, including denials and scopes. Display names and the server's sort order do not matter. Whether
  // an entry is at rest matters only where the draft adds its account again: somebody can have done that already. The
  // first half of a save can pause further entries itself, which is no change from elsewhere.
  let conflict: readonly AccessEntry[] | undefined;
  // Reconcile fresh server props on a linked page without replacing an in-progress edit.
  createEffect(
    on(
      () => props.initialEntries,
      (entries) => {
        if (entries && !changes().length && !saving()) {
          conflict = undefined;
          baseline = entries;
          setDraft(emptyDraft(entries));
        }
      },
      { defer: true },
    ),
  );
  const verify = async () => {
    if (!props.loadEntries) return;
    const controller = new AbortController();
    loadAbort = controller;
    const entries = await props.loadEntries(controller.signal);
    if (controller.signal.aborted) return;
    const grants = (rows: readonly AccessEntry[]) =>
      rows
        .map((entry) =>
          JSON.stringify([
            entry.id,
            principalKey(entry.principal),
            entry.permission,
            entry.scope,
            draft().renewed.has(entry.id) && entry.atRest === true,
          ]),
        )
        .sort();
    const current = grants(entries);
    conflict = undefined;
    if (entries.length !== draft().base.length || grants(draft().base).some((entry, index) => current[index] !== entry)) {
      conflict = entries;
      throw new Error(t().accessChanged);
    }
  };

  /** Every staged change goes; what was saved stays (a partial save moved it into the draft's base). */
  const discardAll = () => {
    if (saving()) return;
    setFailed(false);
    setFailure(undefined);
    setRefusals(new Map());
    setDraft((current) => emptyDraft(conflict ?? current.base));
    conflict = undefined;
  };

  // ── What changes ──────────────────────────────────────────────────────
  const changeItems = (): AccessChange[] =>
    changes().map((change) => {
      const name = nameOf(change.row);
      const type = change.row.principal.type;
      if (type === "public")
        return {
          tone: change.kind === "remove" ? "neutral" : "warning",
          icon: "world",
          name,
          text: change.kind === "remove" ? t().publicChangeOff : t().publicChangeOn,
          detail: change.kind === "remove" ? undefined : (props.publicWarning ?? t().publicWarning),
        };
      if (type === "authenticated")
        return {
          tone: "neutral",
          icon: "building",
          name,
          text:
            change.kind === "remove" ? t().signedInChangeOff : t().peopleMay({ level: levelLabel(change.row.principal, change.row.next) }),
        };
      // Code acts with everything its level allows, not only with what it calls today.
      const codeDetail = (level: DraftLevel) =>
        isCodeAccount(change.row.display) ? t().codeMayAll({ level: levelLabel(change.row.principal, level) }) : undefined;
      if (change.kind === "add")
        return {
          tone: "add",
          name,
          text: t().gains({ level: levelLabel(change.row.principal, change.level) }),
          detail: codeDetail(change.level),
        };
      if (change.kind === "renew")
        return { tone: "add", name, text: t().renewed({ level: levelLabel(change.row.principal, change.level) }) };
      if (change.kind === "remove")
        return { tone: "remove", name, text: change.from.permission === "none" ? t().denialRemoved : t().loses };
      return {
        tone: "change",
        name,
        text: `: ${levelLabel(change.row.principal, change.from)} → ${levelLabel(change.row.principal, change.to)}`,
        detail: codeDetail(change.to),
      };
    });

  // ── Save ──────────────────────────────────────────────────────────────
  const review = (): AccessQuestion | undefined => {
    const pending = changes();
    // Turning off signed-in or public access takes access away as well.
    // Removing a denial lets other entries apply again; nobody loses access by it.
    const losing = pending.filter((change) => change.kind === "remove" && change.from.permission !== "none");
    if (losing.length === 0) return;
    const names = new Intl.ListFormat(locale(), { type: "conjunction" }).format(losing.map((change) => nameOf(change.row)));
    const others = pending.length - losing.length;
    return {
      title: t().confirmTitle,
      body: `${t().confirmLoses({ names, name: props.resourceName, count: losing.length })} ${others > 0 ? t().confirmOthers({ count: others }) : t().confirmAlone}`,
      confirm: t().confirmRemove,
      cancel: t().confirmBack,
      danger: true,
    };
  };
  const save = async () => {
    if (changes().length === 0 || saving() || loading() || !canEdit()) return;
    // The save owns the draft from the first click: a second click or an edit while confirming changes nothing.
    setSaving(true);
    try {
      const pending = saveOrder(changes());
      const question = review();
      if ((question && !(await ask(question))) || disposed) return;
      // What the save before said stays until this one sends something.
      setFailure(undefined);
      setRefusals(new Map());
      setFailed(false);
      const reasons: string[] = [];
      const waiting = new Set<string>();
      const open: DraftChange[] = [];
      const stayOpen = (change: DraftChange, reason: string, held?: boolean) => {
        open.push(change);
        setRefusals((current) => new Map([...current, [change.row.key, { change, reason, held }]]));
      };
      for (const change of pending) {
        // In a handover the old manager stays until the new one is there.
        if (open.some((other) => waitsFor(change, other))) {
          const reason = takesAccess(change) ? t().heldBack : t().ownHeldBack;
          waiting.add(reason);
          stayOpen(change, reason, true);
          continue;
        }
        try {
          await store(change);
        } catch (error) {
          // One refused change does not hold up the others of its kind. It stays open, and its row says why.
          if (disposed) return;
          const reason = error instanceof Error ? error.message : t().notSaved;
          stayOpen(change, reason);
          reasons.push(`${nameOf(change.row)} · ${reason}`);
        }
        if (disposed) return;
      }
      if (reasons.length === 0) return close(true);
      setFailure([...waiting, ...reasons].join(" "));
      setFailed(true);
    } finally {
      if (!disposed) setSaving(false);
    }
  };
  const store = async (change: DraftChange) => {
    const level = change.kind === "add" || change.kind === "renew" ? change.level : change.kind === "change" ? change.to : undefined;
    const permission = level?.permission;
    // The dialog never offers a denial, so a pending grant or change always names a grantable level.
    if (permission === "none") throw new Error("A denial is never granted from the dialog");
    if (change.kind === "remove") {
      await props.revokeAccess(change.row.entry!.id);
      if (!disposed) setDraft((current) => applied(current, change));
      return;
    }
    if (!permission) return;
    if (change.kind === "change") {
      await props.updateAccess(change.row.entry!.id, permission, level?.scope);
      if (!disposed) setDraft((current) => applied(current, change));
      return;
    }
    const display = change.row.display;
    const sent = accountId(change.row);
    if (sent) unanswered.add(sent);
    const saved = await props.grantAccess(change.row.principal, permission, display, level?.scope);
    if (sent) unanswered.delete(sent);
    if (disposed) return;
    setDraft((current) =>
      applied(current, change, {
        ...saved,
        displayName: saved.displayName ?? display.displayName,
        groupLabel: saved.groupLabel ?? display.groupLabel,
        avatarHash: saved.avatarHash !== undefined ? saved.avatarHash : display.avatarHash,
        serviceAccountOwner: saved.serviceAccountOwner ?? display.serviceAccountOwner,
        serviceAccountAccess: saved.serviceAccountAccess ?? display.serviceAccountAccess,
        serviceAccountDescription: saved.serviceAccountDescription ?? display.serviceAccountDescription,
        serviceAccountHref: saved.serviceAccountHref ?? display.serviceAccountHref,
        serviceAccountManagedByApp: saved.serviceAccountManagedByApp ?? display.serviceAccountManagedByApp,
        serviceAccountOwnerName: saved.serviceAccountOwnerName ?? display.serviceAccountOwnerName,
      }),
    );
  };
  /** The question before the open changes go, with the dialog or with the page. */
  const discardQuestion = (): AccessQuestion => ({
    title: t().discardTitle,
    body: [t().discardBody({ count: changes().length }), ...createdNotSaved()].join(" "),
    confirm: t().discard,
    cancel: t().keepEditing,
    danger: true,
  });
  const dismiss = async () => {
    if (saving()) return;
    if (changes().length > 0) {
      const discard = await ask(discardQuestion());
      if (!discard || disposed) return;
    }
    // Every saved change makes a new base, so the caller hears of it also when the person drops the rest.
    close(draft().base !== baseline);
  };

  // ── Rows ──────────────────────────────────────────────────────────────
  const kindLine = (row: DraftRow, options?: { grouped: boolean }) => {
    const yours = isYours(row);
    const resting = row.entry?.atRest && !row.renewed ? true : undefined;
    // Where every account is the viewer's own, whose it is says nothing: the app's detail comes first.
    if (props.ownAccounts === "only" && row.entry && !resting) {
      const detail = props.entryDetail?.(row.entry);
      if (detail) return detail;
    }
    const owned = ownerAndPauseLine({ serviceAccountOwnerName: row.display.serviceAccountOwnerName, atRest: resting }, access(), { yours });
    if (owned) return owned;
    // A service account of an object always reads as the server describes it, with its level.
    if (row.principal.type === "service_account" && isCodeAccount(row.display)) return accountLine(row);
    if (row.entry && props.entryDetail) {
      const detail = props.entryDetail(row.entry);
      if (detail) return detail;
    }
    if (row.principal.type === "user") return mails().get(row.principal.userId) ?? (options?.grouped ? "" : t().person);
    if (row.principal.type === "group") return options?.grouped ? "" : t().group;
    // The accounts of Code are answered above.
    if (row.principal.type === "service_account")
      return isCodeAccount(row.display)
        ? t().serviceAccount
        : (serviceAccountWord(row.display, access()) ?? (options?.grouped ? "" : t().serviceAccount));
    return "";
  };
  /**
   * A service account of an object says what it is, as the server describes it, and what it may: "Service account of a
   * mailbox · may edit". Read-only, the level stands there alone instead of beside the row.
   */
  const accountLine = (row: DraftRow) => {
    const level = row.next ?? row.previous;
    return serviceAccountLine(locale(), {
      description: row.display.serviceAccountDescription,
      level: level && level.permission !== "none" ? levelLabel(row.principal, level) : undefined,
      readOnly: !canEdit(),
    });
  };
  /** The signed-in person, marked "You": every Cloud page names them in its shell data, so no app passes them. */
  const viewer = readShellData()?.profile;
  const isViewer = (row: DraftRow) => row.principal.type === "user" && row.principal.userId === viewer?.userId;
  const mark = (row: DraftRow): AccessMark | null => {
    if (!row.previous) return { tone: "ok", label: t().markNew };
    if (!row.next) return { tone: "bad", label: t().markRemoved };
    if (row.renewed) return { tone: "ok", label: t().markRenewed };
    if (levelKey(row.previous.permission, row.previous.scope) !== levelKey(row.next.permission, row.next.scope))
      return { tone: "warn", label: t().markBefore({ level: levelLabel(row.principal, row.previous) }) };
    return null;
  };
  const canRestore = (row: DraftRow) =>
    managerCount(restoreRow(draft(), row), props.effectiveEntries) > 0 || managerCount(draft(), props.effectiveEntries) === 0;
  /** A level of the row's menu: the last manager keeps Manage, every other level is locked for it. */
  const levelOptions = (row: DraftRow) => {
    const protectedRow = lastManagers().has(row.key);
    return rowLevels(row).map((option) => {
      const locked = protectedRow && (option.level !== "admin" || option.scope !== undefined);
      return {
        ...option,
        disabled: locked,
        description: locked ? t().lastManagerOption({ level: manageLabel(row.principal) }) : option.description,
      };
    });
  };
  const chooseLevel = (row: DraftRow, key: string) => {
    const option = rowLevels(row).find((candidate) => candidate.key === key);
    if (option) edit((draftNow) => setLevel(draftNow, row, { permission: option.level, ...(option.scope ? { scope: option.scope } : {}) }));
  };

  // ── General ───────────────────────────────────────────────────────────
  // A stored denial is off: nobody of that audience gets in.
  const granted = (level: DraftLevel | null | undefined) => Boolean(level && level.permission !== "none");
  const generalOn = (type: "authenticated" | "public") => granted(generalRow(type)?.next);
  const toggleGeneral = (type: "authenticated" | "public", value: boolean) => {
    const principal: Principal = { type };
    edit((current) => {
      const existing = draftRows(current).find((candidate) => candidate.key === generalRow(type)?.key);
      if (value) {
        if (!existing?.entry) return addPrincipal(current, principal, { displayName: "" }, existing?.previous ?? firstLevel(principal));
        // A stored grant comes back with its level; a stored denial turns into the first level offered.
        return setLevel(current, existing, granted(existing.previous) ? existing.previous! : firstLevel(principal));
      }
      if (!existing) return current;
      // Switching off again restores a stored denial instead of removing it.
      return existing.entry && existing.previous?.permission === "none" ? restoreRow(current, existing) : removeRow(current, existing);
    });
  };
  const generalDescription = (type: "authenticated" | "public") => {
    const principal: Principal = { type };
    const level = generalRow(type)?.next ?? null;
    if (type === "public") return generalOn(type) ? t().publicOn : t().publicOff;
    if (!generalOn(type)) return t().signedInOff;
    const count = signedInCount();
    return count === undefined
      ? t().signedInOn({ level: levelLabel(principal, level) })
      : t().signedInCountOn({ count, level: levelLabel(principal, level) });
  };
  const generalMark = (type: "authenticated" | "public"): AccessMark | null => {
    const current = generalRow(type);
    if (!current) return null;
    if (!current.previous && current.next) return { tone: "warn", label: t().markBeforeOff };
    return mark(current);
  };

  // ── Service accounts by handle ────────────────────────────────────
  const foundDescriptions = new Map<string, string>();
  const withDescription = (principal: Principal, display: DraftDisplay): DraftDisplay => {
    const description = principal.type === "service_account" ? foundDescriptions.get(principal.serviceAccountId) : undefined;
    return description ? { ...display, serviceAccountDescription: description } : display;
  };
  /**
   * A level the row may take, else its first one: a level chosen before adding (such as Manage) that the principal
   * cannot have, such as Manage for Code, for an agent or for an own account, falls back to the first level offered to it.
   */
  const startLevel = (principal: Principal, account: AccountFacts, wanted?: string): DraftLevel => {
    const option = wanted ? levelsFor(principal, account).find((candidate) => candidate.key === wanted) : undefined;
    return option ? { permission: option.level, ...(option.scope ? { scope: option.scope } : {}) } : firstLevel(principal, account);
  };
  const addFound = (account: FoundServiceAccount, level?: string) => {
    edit((current) =>
      addPrincipal(
        current,
        account.principal,
        { ...account.display, ...(account.description ? { serviceAccountDescription: account.description } : {}) },
        startLevel(account.principal, account.display, level),
      ),
    );
  };

  /** Adds a service account of the viewer. Where its entry is at rest, saving makes that entry count again. */
  const addOwn = (account: OwnAccount, level?: string) => {
    addYours([{ id: account.id, active: true }]);
    addSelected({ type: "service_account", serviceAccountId: account.id }, ownDisplay(account), level);
  };
  /** The accounts made from here. They stay when the person gives none of them access. */
  const [created, setCreated] = createSignal<readonly OwnAccount[]>([]);
  const addCreated = (account: OwnAccount, level?: string) => {
    setCreated((current) => [...current, account]);
    addOwn(account, level);
  };
  /**
   * Accounts whose grant was sent and never confirmed. An answer can get lost after the server saved the grant, so nobody
   * knows whether they have access.
   */
  const unanswered = new Set<string>();
  /** One sentence for each new account without such a row. */
  const createdWithout = (has: (row: DraftRow) => boolean) =>
    created()
      .filter(({ id }) => !rows().some((row) => accountId(row) === id && has(row)))
      .map(({ id, name }) => (unanswered.has(id) ? t().createdAccessUnknown({ name }) : t().createdWithoutAccess({ name })));
  /** The new accounts that have no access when the dialog goes now. */
  const createdNotSaved = () => createdWithout((row) => row.entry !== undefined);
  /** How an own account is listed, before the server names it. */
  const ownDisplay = (account: OwnAccount): DraftDisplay => ({
    displayName: account.name,
    serviceAccountOwner: "person",
    serviceAccountAccess: "own",
    serviceAccountOwnerName: viewer?.name ?? "",
  });
  /** The owner can add a service account again whose entry gives no access now. The server refuses one that does not work. */
  const canRenew = (row: DraftRow) =>
    Boolean(props.ownAccounts && canEdit() && row.entry?.atRest && row.next && !row.renewed && yours().get(accountId(row) ?? "")?.active);
  const renew = (row: DraftRow) =>
    edit((current) =>
      row.next ? renewRow(current, row, startLevel(row.principal, row.display, levelKey(row.next.permission, row.next.scope))) : current,
    );

  /** Adds a principal with its first level, or with `level` (a level key) where the principal may have it. */
  const addSelected = (principal: Principal, display: DraftDisplay, level?: string) =>
    edit((current) => addPrincipal(current, principal, withDescription(principal, display), startLevel(principal, display, level)));

  return {
    t,
    access,
    canEdit,
    findServiceAccount,
    draft,
    loadState,
    loading,
    load,
    saving,
    failed,
    failure,
    rows,
    mails,
    signedInCount,
    changes,
    lastManagers,
    levels,
    levelsFor,
    rowLevels,
    manageLabel,
    levelLabel,
    firstLevel,
    startLevel,
    nameOf,
    generalRow,
    peopleRows,
    objectAccountRows,
    readOnlyLine,
    showGeneral,
    canAddObjectAccounts,
    showObjectAccounts,
    edit,
    discardAll,
    changeItems,
    review,
    verify,
    save,
    dismiss,
    discardQuestion,
    kindLine,
    accountLine,
    isViewer,
    isYours,
    ownDisplay,
    startLevel,
    addOwn,
    addCreated,
    /** The new accounts that the draft leaves without access. */
    createdLeftOut: () => createdWithout((row) => row.next !== null),
    createdNotSaved,
    canRenew,
    renew,
    refusal,
    refused: () => rows().filter((row) => refusal(row) !== undefined).length,
    mark,
    canRestore,
    levelOptions,
    chooseLevel,
    generalOn,
    toggleGeneral,
    generalDescription,
    generalMark,
    foundDescriptions,
    withDescription,
    addFound,
    addSelected,
  };
}

export type AccessDialogState = ReturnType<typeof createAccessDialogState>;
