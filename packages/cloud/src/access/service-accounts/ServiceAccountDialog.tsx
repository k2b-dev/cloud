import { listenPopState, protectUnsavedInput } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import {
  Band,
  Button,
  Canvas,
  Check,
  type ConfirmOptions,
  confirm,
  createTypedFields,
  DangerZone,
  Dialog,
  Field,
  Group,
  Notice,
  Row,
  Text,
  usePhone,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, createUniqueId, type JSX, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { ProfilePictureChange, ProfilePictureState } from "../../account/ProfilePictureDialog";
import { insideMobileApp } from "../../browser/app-session";
import { randomRobotAvatar } from "../../contracts/avatar";
import { renderAvatarSvg } from "../../shared/avatar-art";
import { AccountFace, AccountPortrait, nameProblem } from "./AccountFace.port";
import { type AccountDraft, type AccountHome, type HomeAccount, readAccount } from "./account-home";
import type { AccountList } from "./account-list";
import { accountImage } from "./account-words";
import { changed, refusalText, ServiceAccountError } from "./api";
import { KeyOnce, KeyValidityField, type ValidityChoice } from "./KeyParts";
import { dayTooLate, endsWithinADay, endWhen, isDay, type KeyValidity, keyEndLine, usedWhen, validUntil, zoneOf } from "./key-time";
import { RetryNotice } from "./RetryNotice";

/** The picture of an account that does not exist yet, as the picture dialog reads and writes it. */
const newPicture = (): ProfilePictureState => ({
  kind: "built",
  built: randomRobotAvatar(),
  hasPhoto: false,
  photo: null,
  avatarHash: null,
});
const withChange = (picture: ProfilePictureState, change: ProfilePictureChange): ProfilePictureState => {
  if ("dataUrl" in change) return { ...picture, kind: "photo", hasPhoto: true, photo: change.dataUrl };
  return "built" in change ? { ...picture, kind: "built", built: change.built } : { ...picture, kind: change.use };
};
/** What the service takes: an account has a photo or a robot, never the face of a person. */
const pictureInput = (change: ProfilePictureChange) => {
  if ("dataUrl" in change) return change;
  if ("built" in change) return change.built.kind === "robot" ? { built: change.built } : undefined;
  return change.use === "initials" ? undefined : { use: change.use };
};
const pictureSource = ({ kind, photo, built }: ProfilePictureState) => {
  if (kind === "photo" && photo) return photo;
  return built ? `data:image/svg+xml,${encodeURIComponent(renderAvatarSvg(built))}` : undefined;
};

/** What a new key was made for: with its account, for an account without one, or in place of an old one. */
type NewKey = { id: string; token: string; from: "created" | "added" | "replaced" };
type Step = "form" | "validity" | "key" | "ready";
type Key = NonNullable<HomeAccount["key"]>;
/** "As before" exists only with a key to replace and with the end that it has. */
type KeyPlan =
  | { replaces: null; validity: KeyValidity }
  | { replaces: Key; keeps: string | null; validity: KeyValidity }
  | { replaces: Key; keeps: string; validity: "keep" };

/**
 * One dialog for the whole life of an account: create it, see its key once, change it, replace its key and delete it.
 * A step takes the place of the one before, so the focus never has to find its way between two dialogs. Whose accounts
 * they are, an object's or a person's, stands in its `home`.
 */
export function ServiceAccountDialog(props: {
  /** Where the account lives. It never changes while the dialog is there. */
  home: AccountHome;
  /** Null for a new account. */
  account: HomeAccount | null;
  /** What somebody had entered before they left to sign in again. */
  draft?: AccountDraft;
  /** The list behind the dialog. It is read again when something changed, here or elsewhere. */
  list: AccountList;
  close: () => void;
}) {
  const { home, draft } = props;
  const t = () => home.t;
  const toast = useToast();
  const phone = usePhone();
  const time = () => ({ t: t(), locale: home.locale, now: home.now(), timeZone: home.timeZone });
  const [account, setAccount] = createSignal(props.account);
  const [step, setStep] = createSignal<Step>(draft && props.account?.status === "active" ? "validity" : "form");
  const [name, setName] = createSignal(draft?.name ?? props.account?.name ?? "");
  const [access, setAccess] = createSignal(props.account ? props.account.access : (draft?.access ?? home.firstAccess));
  const [withKey, setWithKey] = createSignal(draft?.withKey ?? true);
  /** What the person chose for the end of a new key, or null, and whether the step opened for a key without an end. */
  const [wanted, setWanted] = createSignal<AccountDraft["wanted"]>(draft?.wanted ?? { validity: null, endless: false });
  const choose = (next: { validity: ValidityChoice } | { day: string }) => {
    setError(null);
    setWanted((now) => ({ ...now, ...next }));
  };
  /** The end that a key made now would have, or undefined while the chosen day cannot be used. */
  const endOf = (validity: KeyValidity) =>
    validity === "date" && wanted().day === overAtServer()
      ? undefined
      : validUntil(validity, { now: home.now(), day: wanted().day, timeZone: home.timeZone });
  /** A chosen day that the server refused because it is over. The clock of the page can be behind. */
  const [overAtServer, setOverAtServer] = createSignal<string>();
  /**
   * How often the person asked for a key, so the field for the day says what is wrong with it. Each time looks at the
   * clock again: a day that was right can be over by then, and nothing else hears that.
   */
  const [dayTries, setDayTries] = createSignal(0);
  const askedForDay = () => setDayTries((tries) => tries + 1);
  const dayError = () => {
    if (!dayTries() || endOf("date") !== undefined) return undefined;
    return dayTooLate(wanted().day ?? "") ? t().dayTooLate : t().dayRequired;
  };
  const dayId = createUniqueId();
  const typed = createTypedFields();
  /** Says at the field and before anything is sent that the chosen day cannot be used. */
  const dayRefused = (validity: KeyValidity | "keep") => {
    if (validity !== "date") return false;
    askedForDay();
    const readable = typed.check();
    if (readable && endOf("date") !== undefined) return false;
    const input = document.getElementById(dayId);
    if (readable) input?.focus();
    // The focus alone brings the control into view. On a phone its error can still lie under the foot of the sheet.
    input?.closest("[data-k2-part='Field']")?.scrollIntoView({ block: "nearest" });
    return true;
  };
  /** The end of a key that has no old one to follow: 90 days, or what the person chose. */
  const newValidity = (): KeyValidity => {
    const { validity } = wanted();
    return validity === null || validity === "keep" ? "90" : validity;
  };
  /**
   * The server says with `state` whether a key works. The clock of the page only hears when an end that was still ahead
   * has passed, so a device with a wrong time takes no old end from the choice.
   */
  const [passed, setPassed] = createSignal<string>();
  let ahead: string | undefined;
  const notePassed = () => {
    if (ahead && home.now().getTime() >= Date.parse(ahead)) setPassed(ahead);
  };
  /**
   * The key that a new one takes the place of, and the end of the new one. Read from the account as it is now, because
   * somebody else can replace or delete the key while the step is open: what the field shows is what the request sends.
   */
  const plan = createMemo((): KeyPlan => {
    const { validity, endless } = wanted();
    const key = account()?.key;
    if (!key) return { replaces: null, validity: newValidity() };
    // The end of a key that is over is no end for a new one.
    const keeps = key.state === "expired" || key.expiresAt === passed() ? null : key.expiresAt;
    if (keeps && (validity === null || validity === "keep")) return { replaces: key, keeps, validity: "keep" };
    // Without an end only if the person chose that, or saw a key without one from the start.
    return { replaces: key, keeps, validity: validity === null && endless && !key.expiresAt ? "never" : newValidity() };
  });
  const [picture, setPicture] = createSignal(draft?.picture ?? newPicture());
  const [pictureChanged, setPictureChanged] = createSignal(draft?.picture !== undefined);
  const [newKey, setNewKey] = createSignal<NewKey | null>(null);
  const [copied, setCopied] = createSignal(false);
  const [tried, setTried] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let nameInput: HTMLElement | undefined;
  /** Aborted when the dialog goes, also because the section shows another object: what it opened goes with it. */
  const gone = new AbortController();
  onCleanup(() => gone.abort());

  /** The mobile app may change an account, but it creates and deletes neither accounts nor keys. */
  const inApp = insideMobileApp();
  const managed = () => account()?.managedBy ?? null;
  /** Somebody deleted the account elsewhere, or the person lost what it belongs to: there is nothing left to change. */
  const [deleted, setDeleted] = createSignal(false);
  const usable = () => account()?.status === "active" && !deleted();
  /** The key in sight is over: the account has another one or none by now, or the server says that it does not work. */
  const keyOver = () => {
    const shown = newKey();
    const now = account()?.key;
    return shown !== null && (now?.id !== shown.id || (now.state !== "active" && usable()));
  };
  const image = () => {
    const known = account();
    return known ? accountImage(known) : pictureSource(picture());
  };
  const shownName = () => name().trim() || t().one;
  const dirty = () => {
    const known = account();
    if (managed() || deleted()) return false;
    return known ? name().trim() !== known.name || access() !== known.access : name().trim() !== "" || pictureChanged();
  };

  /** The step that a press started from leaves the page, and the focus with it: it goes to the first control of the next. */
  const goTo = (next: Step) => {
    // An answer that comes late moves no focus in the dialog that somebody opened since.
    if (gone.signal.aborted) return;
    const frame = document.activeElement?.closest("[data-k2-part='Dialog']");
    setError(null);
    setStep(next);
    queueMicrotask(() => {
      const foot = "[data-slot='foot'] button:not(:disabled)";
      const body = ":is(button, input, [tabindex='0']):not(:disabled, [data-slot='head'] *, [data-slot='foot'] *)";
      const first = next === "form" ? null : frame?.querySelector<HTMLElement>(body);
      (first ?? frame?.querySelector<HTMLElement>(foot))?.focus();
    });
  };
  const goToKey = (key: NewKey) => {
    setCopied(false);
    setNewKey(key);
    goTo("key");
  };

  /** What the account is now. A field that the person left alone follows it, so Save never takes back somebody else's change. */
  const follow = (now: HomeAccount) => {
    const before = account();
    if (before && name() === before.name) setName(now.name);
    if (before && access() === before.access) setAccess(now.access);
    setAccount(now);
  };

  /** Counts the changes from here, so an answer that was asked for before one never takes it back. */
  let changes = 0;
  /** Disabled meanwhile, or waiting for its app: trying again gives no key, and the form says why. */
  const leaveKeyStep = () => {
    if (step() === "validity" && !usable()) goTo("form");
  };
  // The row and the dialog never say two things about the same key. A row with the key that the dialog has knows at least as
  // much about its use, whichever read brought it. Everything else in the row can be from before a change.
  createEffect(() => {
    const known = account();
    if (!known) return;
    const key = props.list.listed(known.id)?.key;
    if (key && key !== known.key && key.id === known.key?.id) setAccount({ ...known, key });
  });
  /** The account could not be read again: nobody knows what is true now. */
  const [stale, setStale] = createSignal(false);
  /** Counts the looks at the account: the latest one makes the ones before it needless. */
  let looks = 0;
  /**
   * Reads the list again, and the dialog follows it, also when the account stands on a page that the list did not read. An
   * answer that was asked for before a change says nothing, not even that the account is gone: every change reads again itself.
   */
  const readAgain = async (id: string, leavesKeyStep = true) => {
    const before = changes;
    const mine = ++looks;
    const outdated = () => gone.signal.aborted || deleted() || changes !== before || looks !== mine;
    const read = await props.list.read();
    if (outdated()) return;
    const now = read ? (props.list.listed(id) ?? (await readAccount(home, id).catch(() => undefined))) : undefined;
    if (outdated()) return;
    if (now === null) {
      setDeleted(true);
      // A new key that is in sight stays until the person is done with it.
      if (step() === "form" || step() === "validity") goTo("form");
      return;
    }
    setStale(!now);
    if (!now) return;
    follow(now);
    if (leavesKeyStep) leaveKeyStep();
  };
  /**
   * Somebody looks at the account: what it is now, such as when its key was last used, comes from the server. A read that
   * is on its way may be older than this look, so it does not count for it. The list joins the looks that wait.
   */
  const look = () => {
    const known = account();
    if (known && !deleted() && !busy() && !gone.signal.aborted) void readAgain(known.id);
  };
  onMount(() => {
    look();
    // Back from the program that got the key, or from another tab.
    const back = () => {
      if (document.visibilityState === "visible") look();
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) leaving = false;
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    window.addEventListener("pageshow", restored);
    onCleanup(() => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("pageshow", restored);
    });
  });

  // A key can end while the dialog is open. Then the field offers its end no more, and the dialog reads the account.
  const endingAt = createMemo(() => {
    const key = account()?.key;
    return key && key.state !== "expired" ? key.expiresAt : null;
  });
  createEffect(() => {
    const end = endingAt();
    if (!end) return;
    const left = Date.parse(end) - home.now().getTime();
    if (left <= 0) return;
    ahead = end;
    // A timer cannot wait longer than 24 days. The look before the request still sees such an end pass.
    if (left > 2 ** 31 - 2000) return;
    const timer = setTimeout(() => {
      notePassed();
      look();
    }, left + 1000);
    onCleanup(() => clearTimeout(timer));
  });

  /** The person agreed to sign in again and leaves the page for it. What was entered goes along. */
  let leaving = false;
  const signInAgain = async (again: NonNullable<AccountHome["signInAgain"]>) => {
    const agreed = await ask(again.question());
    if (gone.signal.aborted) return;
    // Whoever says no is back where they were, with everything still there.
    if (!agreed) return look();
    const known = account();
    leaving = true;
    const left = again.leave({
      accountId: known?.id ?? null,
      name: name() === known?.name ? null : name(),
      access: access(),
      withKey: withKey(),
      // A day that cannot be read back would take everything else with it.
      wanted: isDay(wanted().day ?? "") ? wanted() : { ...wanted(), day: undefined },
      picture: known ? undefined : picture(),
    });
    if (left) return;
    leaving = false;
    setError(again.noRoom());
  };
  /** Shows the refusal, and what is true now: after an answer that got lost the change may have happened. */
  const refused = async (cause: Error) => {
    if (deleted()) return;
    if (home.signInAgain && cause instanceof ServiceAccountError && cause.code === "REAUTHENTICATE") return signInAgain(home.signInAgain);
    const dayOver = cause instanceof ServiceAccountError && cause.code === "API_KEY_END_IN_PAST" && plan().validity === "date";
    if (dayOver) {
      setOverAtServer(wanted().day);
      // The field is locked until the request is over, and a locked field takes no focus.
      queueMicrotask(() => dayRefused("date"));
    } else setError(refusalText(cause, t()));
    const known = account();
    if (known) await readAgain(known.id, cause instanceof ServiceAccountError);
    else await props.list.read();
  };
  function act<V = void>(run: (vars: V) => Promise<void>) {
    return mutation.create<void, V>({
      onBefore: () => {
        changes++;
        setError(null);
      },
      mutation: async (vars) => {
        await home.prepare?.();
        await run(vars);
      },
      onError: (cause) => void refused(cause),
    });
  }

  const create = act<void>(async () => {
    const chosen = access();
    if (!chosen) return;
    // Counted here, when the request goes out. A chosen day can be over by now, after a question that stood open.
    let key: { expiresAt: string | null } | null = null;
    if (withKey()) {
      const expiresAt = endOf(newValidity());
      if (expiresAt === undefined) {
        askedForDay();
        return;
      }
      key = { expiresAt };
    }
    const { kind, photo, built } = picture();
    const made = await changed(withKey() ? t().lostWithKey : t().lostAccount, () =>
      home.create({
        name: name().trim(),
        access: chosen,
        key,
        picture: pictureInput(kind === "photo" && photo ? { dataUrl: photo } : { built: built ?? randomRobotAvatar() }),
      }),
    );
    setAccount(made.account);
    if (made.key) goToKey({ ...made.key, from: "created" });
    else goTo("ready");
    void readAgain(made.account.id);
  });
  const save = act<void>(async () => {
    const known = account();
    const chosen = access();
    if (!known) return;
    await changed(t().lostChange, () =>
      home.save(known.id, {
        ...(name().trim() === known.name ? {} : { name: name().trim() }),
        ...(chosen === null || chosen === known.access ? {} : { access: chosen }),
      }),
    );
    void props.list.read();
    props.close();
  });
  const makeKey = act<void>(async () => {
    const known = account();
    // The old end can have passed since the field was drawn, and then the new key gets an end of its own.
    notePassed();
    const next = plan();
    if (!known) return;
    const request = (): (() => ReturnType<AccountHome["createKey"]>) | undefined => {
      if (next.validity === "keep") return () => home.replaceKey(known.id, next.replaces.id, {});
      const expiresAt = endOf(next.validity);
      if (expiresAt === undefined) return undefined;
      const { replaces } = next;
      return replaces ? () => home.replaceKey(known.id, replaces.id, { expiresAt }) : () => home.createKey(known.id, { expiresAt });
    };
    const send = request();
    if (!send) {
      askedForDay();
      return;
    }
    const made = await changed(next.replaces ? t().lostReplaced : t().lostKey, send);
    follow(made.account);
    goToKey({ ...made.key, from: next.replaces ? "replaced" : "added" });
    void readAgain(known.id);
  });
  const deleteKey = act(async (key: { accountId: string; keyId: string }) => {
    follow(await changed(t().lostChange, () => home.deleteKey(key.accountId, key.keyId)));
    toast(t().keyDeleted, { status: "ok" });
    void readAgain(key.accountId);
    goTo("form");
  });
  const remove = act(async (accountId: string) => {
    await changed(t().lostChange, () => home.remove(accountId));
    toast(t().removed, { status: "ok" });
    void props.list.read();
    props.close();
  });
  const busy = () => [create, save, makeKey, deleteKey, remove].some((deed) => deed.loading());

  const submit = () => {
    setTried(true);
    if (!account() && withKey() && newValidity() === "date") askedForDay();
    if (nameProblem(name(), t())) return nameInput?.focus();
    if (account()) void save.mutate();
    else if (!withKey() || !dayRefused(newValidity())) void create.mutate();
  };
  /** The offer to keep the end of a key that still works. */
  const keptEnd = () => {
    const next = plan();
    return next.replaces && next.keeps ? t().asBefore({ date: endWhen(home.now(), next.keeps, time()) }) : undefined;
  };
  const askForKey = () => {
    setWanted({ validity: null, endless: account()?.key?.expiresAt === null });
    setDayTries(0);
    goTo("validity");
  };
  const askToDeleteKey = async () => {
    const known = account();
    if (!known?.key) return;
    const agreed = await ask({
      title: t().deleteKeyTitle,
      description: t().deleteKeyText({ name: known.name }),
      confirm: t().deleteKeyConfirm,
      cancel: t().cancel,
      danger: true,
    });
    if (agreed) await deleteKey.mutate({ accountId: known.id, keyId: known.key.id });
  };
  const askToRemove = async () => {
    const known = account();
    if (!known) return;
    const agreed = await ask({
      title: t().removeTitle({ name: known.name }),
      description: t().removeText,
      confirm: t().remove,
      cancel: t().cancel,
      danger: true,
    });
    if (agreed) await remove.mutate(known.id);
  };

  const openPicture = async () => {
    const known = account();
    try {
      // The builder with its parts loads with the first press; no page needs it before.
      const { openProfilePictureDialog } = await import("../../account/ProfilePictureDialog");
      if (!known) {
        const next = (change: ProfilePictureState) => {
          setPicture(change);
          setPictureChanged(true);
          return Promise.resolve(change);
        };
        await openProfilePictureDialog({
          subject: "service_account",
          name: shownName(),
          signal: gone.signal,
          load: () => Promise.resolve(picture()),
          save: (change) => next(withChange(picture(), change)),
          deletePhoto: () => next({ ...picture(), kind: "built", hasPhoto: false, photo: null }),
        });
        return;
      }
      const changed = await openProfilePictureDialog({
        subject: "service_account",
        name: known.name,
        signal: gone.signal,
        load: () => home.picture(known.id).load(),
        save: async (change) => {
          const json = pictureInput(change);
          if (!json) throw new Error(t().robotFailed);
          return home.picture(known.id).save(json);
        },
        deletePhoto: () => home.picture(known.id).deletePhoto(),
      });
      if (!changed) return look();
      changes++;
      setAccount((now) => now && { ...now, avatarHash: changed.avatarHash });
      void readAgain(known.id);
    } catch {
      if (!gone.signal.aborted) toast(t().robotFailed, { status: "bad" });
      look();
    }
  };

  /** One question at a time, whoever asks it. While one is open the answer to another is no. */
  let asking = false;
  const ask = async (question: ConfirmOptions): Promise<boolean> => {
    if (asking) return false;
    asking = true;
    try {
      return await confirm({ ...question, signal: gone.signal });
    } finally {
      asking = false;
    }
  };
  /** A key that is over, or one of an account that is gone, is nothing to keep. */
  const losesKey = () => step() === "key" && !copied() && !deleted() && !keyOver();
  /** The one rule for every way out. What was typed in the form is still there behind a new key. */
  const losing = () => !leaving && (busy() || losesKey() || dirty());
  const mayLeave = async (): Promise<boolean> => {
    // The answer on its way may hold a new key.
    if (busy()) return false;
    if (!losing()) return true;
    return ask(
      losesKey()
        ? { title: t().loseTitle, description: t().loseText, confirm: t().lose, cancel: t().stay, danger: true }
        : { title: t().discardTitle, confirm: t().discard, cancel: t().back, danger: true },
    );
  };
  /** The dialog covers the page, so its address does not change until the person goes Back or Forward. */
  const openedAt = window.location.href;
  let agreed = false;
  protectUnsavedInput({
    dirty: losing,
    // Another tab or view of the same page takes the section away, and the dialog with it. The section cannot know which
    // address keeps it. The entry of the picture dialog has the same address and leaves nothing.
    leaves: (url) => url.href !== openedAt,
    confirm: async () => {
      agreed = await mayLeave();
      return agreed;
    },
  });
  // Back and Forward close the dialog, also when the page shows the same object at the other address. A page without page
  // swaps asks nothing before them, so there the dialog stays as long as it has something to lose.
  onCleanup(
    listenPopState(({ url }) => {
      if (url.href !== openedAt && (agreed || !losing())) props.close();
    }),
  );
  const leave = async () => {
    if (await mayLeave()) props.close();
  };
  /** The account was just created, with a key or without one. */
  const isNew = () => step() === "ready" || newKey()?.from === "created";
  /** After a new key of a known account its dialog comes back; a new account is done. */
  const done = async () => {
    const back = !isNew();
    if (losesKey() && !(await mayLeave())) return;
    setNewKey(null);
    if (!back) return props.close();
    goTo("form");
    // The new key may have been used while it was in sight.
    look();
  };

  const title = () => {
    if (isNew()) return usable() && !keyOver() ? t().ready({ name: account()?.name ?? shownName() }) : t().one;
    if (step() === "key") return t().newKey;
    if (step() === "validity") return account()?.key ? t().replaceTitle : t().newKeyTitle;
    return account() ? t().one : t().add;
  };

  /** What a new key opens, where the word in the list is not enough. It stands there before the person creates the key. */
  const opens = () => ((step() === "form" && !account() && withKey()) || step() === "validity" ? home.keyOpens?.(access()) : undefined);

  /** The end of the new key in sight, when it is so near that the person has to know it now. */
  const newKeyEnd = () => {
    const key = account()?.key;
    if (!key?.expiresAt || key.id !== newKey()?.id || keyOver() || !endsWithinADay(key.createdAt, key.expiresAt)) return undefined;
    return keyEndLine(key, time());
  };

  /** The choice of the end of a new key, for both steps that make one. */
  const Validity = (more: { disabled: boolean; noKey?: boolean; beside?: JSX.Element; keep?: string }) => (
    <typed.Fields>
      <KeyValidityField
        t={t()}
        value={plan().validity}
        onChange={(value) => choose({ validity: value })}
        day={wanted().day ?? ""}
        onDay={(day) => choose({ day })}
        timeZone={zoneOf(home)}
        dayError={dayError()}
        dayId={dayId}
        disabled={more.disabled}
        noKey={more.noKey}
        beside={more.beside}
        keep={more.keep}
      />
    </typed.Fields>
  );

  const keyRow = () => {
    const key = account()?.key;
    if (!key)
      return (
        <Row
          icon="key"
          lines={[t().noKey, t().noKeyText]}
          end={
            <Show when={usable() && home.makesKeys && !inApp}>
              <Button variant="ghost" disabled={busy()} onClick={askForKey}>
                {t().createKeyShort}
              </Button>
            </Show>
          }
        />
      );
    return (
      <Row
        icon="key"
        lines={[keyEndLine(key, time()), key.lastUsedAt ? t().usedAlone({ when: usedWhen(key.lastUsedAt, time()) }) : t().neverUsedAlone]}
        end={
          <Show when={!inApp}>
            <Show when={usable() && home.makesKeys}>
              <Button variant="ghost" disabled={busy()} onClick={askForKey}>
                {t().replace}
              </Button>
            </Show>
            <Button variant="ghost" danger disabled={busy()} mutation={deleteKey} failed={false} action={askToDeleteKey}>
              {t().deleteKey}
            </Button>
          </Show>
        }
      />
    );
  };

  const deletedNotice = () => (
    <Notice tone="warn" title={t().deleted}>
      {t().deletedText}
    </Notice>
  );
  /** Whatever was typed can still be read, and nothing can be pressed but Close. */
  const deletedForm = () => (
    <>
      {deletedNotice()}
      <Canvas label={t().one}>
        <AccountFace image={image()} name={name()} words={t()} disabled onName={setName} onRobot={() => {}} />
      </Canvas>
    </>
  );
  const statusNotice = () => (
    <>
      <Show when={account()?.status === "disabled"}>
        <Notice tone="warn" title={t().disabled}>
          {t().disabledText}
        </Notice>
      </Show>
      <Show when={account()?.status === "waiting"}>
        <Notice tone="note" title={t().waiting}>
          {t().waitingText}
        </Notice>
      </Show>
    </>
  );
  const form = () => (
    <>
      {statusNotice()}
      <Canvas label={t().one}>
        <AccountFace
          image={image()}
          name={name()}
          words={t()}
          error={tried() ? nameProblem(name(), t()) : undefined}
          disabled={busy()}
          onName={setName}
          onRobot={() => void openPicture()}
          input={(input) => {
            nameInput = input;
          }}
        />
      </Canvas>
      <home.AccessField
        account={account()}
        value={access()}
        disabled={busy()}
        onChange={(value) => {
          setError(null);
          setAccess(value);
        }}
      />
      <Show when={account()} fallback={newKeyChoice()}>
        {keyRow()}
        <Show when={phone() && !inApp}>
          <DangerZone
            label={t().remove}
            items={[
              {
                title: t().remove,
                text: t().removeText,
                action: { label: t().deleteKey, danger: true, disabled: busy(), onClick: () => void askToRemove() },
              },
            ]}
          />
        </Show>
      </Show>
    </>
  );
  const newKeyChoice = () => (
    <>
      <Group icon="key" title={t().apiKey}>
        <Validity
          disabled={!withKey() || busy()}
          noKey={!withKey()}
          beside={
            <Field>
              <Check
                label={t().createKey}
                description={t().createKeyMeta}
                checked={withKey()}
                disabled={busy()}
                onChange={(checked) => {
                  setError(null);
                  setWithKey(checked);
                }}
              />
            </Field>
          }
        />
      </Group>
      <Band tone="note" label={t().inHistory}>
        <Text type="meta" muted>
          {t().inHistory}
        </Text>
        <home.Preview name={shownName()} image={image()} access={access()} />
      </Band>
    </>
  );
  return (
    <Dialog
      title={title()}
      meta={step() === "form" && !account() ? t().createMeta : undefined}
      open
      wide={step() === "form" && !account()}
      busy={busy()}
      // Neither a key that nobody has copied nor something typed goes with a stray press outside.
      dismissible={step() !== "key" && !dirty()}
      onOpenChange={(open) => {
        if (!open) void leave();
      }}
      firstFocus={() => (account() ? undefined : nameInput)}
      status={
        <Show
          when={error()}
          fallback={
            <Show when={opens()}>
              {(words) => (
                <Text tone="warn" icon="alert-triangle">
                  {words()}
                </Text>
              )}
            </Show>
          }
        >
          {(message) => (
            <Text tone="bad" icon="alert-circle">
              {message()}
            </Text>
          )}
        </Show>
      }
      footStart={
        <Show when={step() === "form" && account() && !managed() && !deleted() && !inApp}>
          <Button variant="text" danger disabled={busy()} mutation={remove} failed={false} action={askToRemove}>
            {t().remove}
          </Button>
        </Show>
      }
      foot={
        <Switch>
          <Match when={managed() || (deleted() && step() === "form")}>
            <Button onClick={() => props.close()}>{t().close}</Button>
          </Match>
          <Match when={step() === "form"}>
            <Button disabled={busy()} onClick={() => void leave()}>
              {t().cancel}
            </Button>
            <Button
              variant="primary"
              disabled={account() !== null && !dirty()}
              mutation={account() ? save : create}
              failed={false}
              action={submit}
            >
              {account() ? t().save : t().create}
            </Button>
          </Match>
          <Match when={step() === "validity"}>
            <Button disabled={busy()} onClick={() => goTo("form")}>
              {t().back}
            </Button>
            <Button
              variant="primary"
              danger={account()?.key != null}
              disabled={!usable()}
              reason={account()?.status === "waiting" ? t().waiting : t().disabled}
              mutation={makeKey}
              failed={false}
              action={() => {
                if (!dayRefused(plan().validity)) void makeKey.mutate();
              }}
            >
              {account()?.key ? t().replaceKey : t().createKey}
            </Button>
          </Match>
          <Match when={true}>
            <Button onClick={() => void done()}>{t().done}</Button>
          </Match>
        </Switch>
      }
    >
      <Show when={stale() && !deleted()}>
        <RetryNotice title={t().accountStale} label={t().retry} onRetry={look}>
          {t().refreshFailedText}
        </RetryNotice>
      </Show>
      <Switch>
        <Match when={deleted() && step() === "form"}>{deletedForm()}</Match>
        <Match when={managed() && home.ReadOnly && account()}>{(known) => <Dynamic component={home.ReadOnly} account={known()} />}</Match>
        <Match when={step() === "form"}>{form()}</Match>
        <Match when={step() === "validity"}>
          {statusNotice()}
          <Text>{account()?.key ? t().replaceText : t().newKeyText({ name: account()?.name ?? "" })}</Text>
          <Validity disabled={busy() || !usable()} keep={keptEnd()} />
        </Match>
        <Match when={true}>
          <Show when={deleted()} fallback={statusNotice()}>
            {deletedNotice()}
          </Show>
          <Show when={keyOver() && !deleted()}>
            <Notice tone="warn" title={t().keyOver}>
              {t().keyOverText}
            </Notice>
          </Show>
          <Canvas label={account()?.name ?? t().one}>
            <AccountPortrait image={image()} />
          </Canvas>
          <Show when={newKey()}>
            {(key) => (
              <KeyOnce
                t={t()}
                token={key().token}
                hint={key().from === "replaced" ? t().onlyOnceReplaced : t().onlyOnce}
                end={newKeyEnd()}
                copied={copied()}
                onCopied={() => setCopied(true)}
              />
            )}
          </Show>
          <Show when={isNew() && usable() && !keyOver() && !stale()}>
            <Show when={!account()?.key}>
              <Text>{t().readyWithoutKey}</Text>
            </Show>
            <home.Ready access={access()} withKey={account()?.key?.state === "active"} />
          </Show>
        </Match>
      </Switch>
    </Dialog>
  );
}
