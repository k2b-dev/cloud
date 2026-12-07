import { freeipa } from "@k2b/cloud/server/services";
import { accountSource, audit, type FreeIpaConfig, getFreeIpaConfig, logger, settings } from "@k2b/cloud/services";
import { groupsOf, scopeOf } from "../accounts/sign-in";
import { sourceAccountOf } from "../accounts/snapshot";
import { withLock } from "../requests/lock";

const log = logger("freeipa:me");

type Entry = Record<string, unknown>;
type Answer = Awaited<ReturnType<typeof freeipa.client.call>>;

/** The signed-in person, as the request carries them. */
export type Person = { id: string; uid: string; provider: string; roles: readonly string[] };

/** One SSH public key of the account and FreeIPA's fingerprint of it. */
export type SshKey = { key: string; fingerprint: string | null };

/** The person's own FreeIPA account, read from FreeIPA. */
export type OwnAccount = {
  handle: string;
  email: string | null;
  displayName: string;
  phone: string;
  /** Read only: FreeIPA administrators maintain them. Empty when not set. */
  mobile: string;
  employeeType: string;
  address: Address;
  sshKeys: SshKey[];
  linux: { uidNumber: number | null; gidNumber: number | null; home: string | null; shell: string | null };
  expiresAt: string | null;
  /** When FreeIPA's password policy asks for a new password; null without a policy expiry. */
  passwordExpiresAt: string | null;
  /** `allowed`: the person can extend the account now; `never_expires`: it has no expiry; `off`: extending is switched off. */
  extend: "allowed" | "never_expires" | "off";
};

export type Address = { street: string; postalCode: string; city: string; state: string };
export type Contact = { phone: string; address: Address };

/**
 * Why a step did not happen. `not_owner`: this application does not manage the FreeIPA accounts yet; `not_freeipa`:
 * the signed-in account is not a FreeIPA account of this source; `not_eligible`: the account is locked, expired or
 * outside the sync scope.
 */
export type MeErrorCode =
  | "not_owner"
  | "not_freeipa"
  | "unavailable"
  | "wrong_password"
  | "password_expired"
  | "password_rejected"
  | "contact_invalid"
  | "key_invalid"
  | "key_exists"
  | "too_many_keys"
  | "extend_off"
  | "never_expires"
  | "not_eligible"
  | "busy";

const STATUS: Record<MeErrorCode, number> = {
  not_owner: 404,
  not_freeipa: 404,
  unavailable: 503,
  wrong_password: 400,
  password_expired: 400,
  password_rejected: 400,
  contact_invalid: 400,
  key_invalid: 400,
  key_exists: 409,
  too_many_keys: 400,
  extend_off: 409,
  never_expires: 409,
  not_eligible: 409,
  busy: 409,
};

export type MeError = { code: MeErrorCode; message: string; status: number };
export type MeResult<T> = { ok: true; data: T } | { ok: false; error: MeError };

const ok = <T>(data: T): MeResult<T> => ({ ok: true, data });
const fail = <T>(code: MeErrorCode): MeResult<T> => ({ ok: false, error: { code, message: code, status: STATUS[code] } });

/**
 * Every read of the account carries its whole key list, so the number of keys and their size bound it: 100 keys of at
 * most 8 KiB in UTF-8 (an RSA key of 16,384 bits is under 3 KiB), and one MiB for the whole list, also with keys an
 * administrator added in FreeIPA.
 */
export const SSH_KEY_LIMITS = { keys: 100, length: 8192, total: 1_048_576 } as const;

const bytes = (text: string) => new TextEncoder().encode(text).byteLength;

/** The key types FreeIPA accepts, with their base64 body and an optional comment. */
export const SSH_KEY_PATTERN =
  /^(ssh-(rsa|ed25519|dss)|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)\s+[A-Za-z0-9+/]+={0,3}(?:\s+.+)?$/;

/** A key without its comment: two keys with the same type and body are the same key. */
const keyBody = (key: string) => key.trim().split(/\s+/).slice(0, 2).join(" ");

/** What the steps use: Core's FreeIPA connection and settings, the account-source contract, and the app's setting. */
export type MeDeps = {
  /** The connection settings, or null while FreeIPA is disabled or incomplete. */
  config: () => Promise<FreeIpaConfig | null>;
  /** One call; without `ipaSession` it runs with the service connection. */
  call: (config: FreeIpaConfig, method: string, args: string[], options: Record<string, unknown>, ipaSession?: string) => Promise<Answer>;
  login: (config: FreeIpaConfig, handle: string, password: string) => ReturnType<typeof freeipa.session.login>;
  source: Pick<typeof accountSource, "status" | "accountOf" | "upsert">;
  /**
   * Runs one change of the person's account while no other change of it runs in this application, or answers `busy`:
   * each change reads the entry inside, so two changes never write what the other one read before. `held` tells
   * whether the lock still holds; a lost database session loses it.
   */
  lock: <T>(person: Person, busy: T, work: (held: () => Promise<boolean>) => Promise<T>) => Promise<T>;
  /** Whether people may extend their FreeIPA account themselves (F4). */
  selfExtend: () => Promise<boolean>;
  /** Days a FreeIPA account runs from an extension, from Core's account settings; null or 0 for no expiry. */
  expiryDays: () => Promise<number | null>;
  now: () => Date;
};

export const meDeps: MeDeps = {
  config: async () => {
    const config = await getFreeIpaConfig();
    return config.enabled && config.configured ? config : null;
  },
  call: async (config, method, args, options, ipaSession) =>
    freeipa.client.call({
      url: config.url,
      ipaSession:
        ipaSession ??
        (await freeipa.session.getServiceSession({
          url: config.url,
          serviceUser: config.serviceUser,
          servicePassword: config.servicePassword,
        })),
      method,
      args,
      options,
    }),
  login: (config, handle, password) => freeipa.session.login({ url: config.url, username: handle, password }),
  source: accountSource,
  lock: (person, busy, work) => withLock(`freeipa.me:${person.id.toLowerCase()}`, busy, work),
  selfExtend: async () => (await settings.get<boolean>("freeipa.self_extend")) !== false,
  expiryDays: () => settings.get<number | null>("user.account.ipa_expires_days"),
  now: () => new Date(),
};

/** The bound entry, and whether this change still holds the account's lock. */
type Bound = { config: FreeIpaConfig; entry: Entry; externalId: string; held: () => Promise<boolean> };

const str = (value: unknown) => freeipa.util.str(value);
const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]).filter((v): v is string => typeof v === "string");

/** The entry FreeIPA holds under this username now: null when there is none, undefined when FreeIPA gave no answer. */
const readEntry = async (deps: MeDeps, config: FreeIpaConfig, uid: string): Promise<Entry | null | undefined> => {
  let answer: Answer;
  try {
    answer = await deps.call(config, "user_show", [uid], { all: true });
  } catch (error) {
    log.warn("FreeIPA entry lookup failed", { error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
  if (answer.error?.kind === "rpc" && answer.error.name === "NotFound") return null;
  const entry = (answer.result as { result?: unknown } | null)?.result;
  return answer.error || !entry || typeof entry !== "object" ? undefined : (entry as Entry);
};

/**
 * The person's FreeIPA entry, while this application owns the source: read by the person's username and accepted only
 * when Core binds that entry's unique ID to this very account. Another account's entry with the same name is never read
 * or written.
 */
const bind = async (deps: MeDeps, person: Person, held: () => Promise<boolean>): Promise<MeResult<Bound>> => {
  if (person.provider !== "ipa") return fail("not_freeipa");
  const status = await deps.source.status();
  if (!status.ok) return fail(status.error.code === "account_source_not_declared" ? "not_owner" : "unavailable");
  if (!status.data.owned || !status.data.next) return fail("not_owner");
  const config = await deps.config();
  if (!config) return fail("unavailable");
  const entry = await readEntry(deps, config, person.uid);
  if (entry === null) return fail("not_freeipa");
  if (!entry) return fail("unavailable");
  const externalId = str(entry.ipauniqueid);
  if (!externalId) return fail("not_freeipa");
  const owner = await deps.source.accountOf({ externalId });
  if (!owner.ok) return fail("unavailable");
  if (owner.data.account !== person.id) return fail("not_freeipa");
  return ok({ config, entry, externalId, held });
};

const sshKeysOf = (entry: Entry): SshKey[] => {
  const fingerprints = strings(entry.sshpubkeyfp);
  return strings(entry.ipasshpubkey).map((key, index) => ({ key, fingerprint: fingerprints[index] ?? null }));
};

const accountOf = async (deps: MeDeps, entry: Entry): Promise<OwnAccount> => {
  const expires = freeipa.util.parseGeneralizedTime(entry.krbprincipalexpiration);
  const given = str(entry.givenname);
  const family = str(entry.sn);
  return {
    handle: str(entry.uid),
    email: str(entry.mail) || null,
    displayName: str(entry.displayname) || [given, family].filter(Boolean).join(" ") || str(entry.uid),
    phone: str(entry.telephonenumber),
    mobile: str(entry.mobile),
    employeeType: str(entry.employeetype),
    address: { street: str(entry.street), postalCode: str(entry.postalcode), city: str(entry.l), state: str(entry.st) },
    sshKeys: sshKeysOf(entry),
    linux: {
      uidNumber: freeipa.util.num(entry.uidnumber),
      gidNumber: freeipa.util.num(entry.gidnumber),
      home: str(entry.homedirectory) || null,
      shell: str(entry.loginshell) || null,
    },
    expiresAt: expires ? expires.toISOString() : null,
    passwordExpiresAt: freeipa.util.parseGeneralizedTime(entry.krbpasswordexpiration)?.toISOString() ?? null,
    extend: !expires ? "never_expires" : (await deps.selfExtend()) ? "allowed" : "off",
  };
};

const actorOf = (person: Person) => ({ userId: person.id, uid: person.uid, provider: person.provider, roles: person.roles });
const targetOf = (person: Person) => ({ type: "user", id: person.id, label: person.uid, provider: "freeipa" });

/** Records a write of the person's own account, also a refused one. */
const recorded = <T>(action: string, person: Person, result: MeResult<T>, metadata?: Record<string, unknown>) =>
  (result.ok ? audit.recordResultAfterSideEffect : audit.recordResult)({
    action: `freeipa.me.${action}`,
    actor: actorOf(person),
    target: targetOf(person),
    metadata: metadata ?? null,
    result,
  });

/**
 * A write with the service connection, only while the change still holds the account's lock; FreeIPA's refusal of a
 * value is `invalid`. A value to remove that is gone already leaves the entry as FreeIPA holds it now. FreeIPA writes by
 * username, so the answer's unique ID shows whether the write reached the bound entry: an administrator may have renamed
 * it and given its name to another entry since it was read. Such a write fails and is logged, and `undo` names what
 * takes it back.
 */
const modify = async (
  deps: MeDeps,
  bound: Bound,
  person: Person,
  options: Record<string, unknown>,
  invalid: MeErrorCode,
  undo?: (reached: Entry) => Record<string, unknown> | null,
): Promise<MeResult<Entry>> => {
  if (!(await bound.held())) return fail("busy");
  let answer: Answer;
  try {
    answer = await deps.call(bound.config, "user_mod", [person.uid], { ...options, all: true });
  } catch (error) {
    log.warn("FreeIPA write failed", { error: error instanceof Error ? error.message : String(error) });
    return fail("unavailable");
  }
  // a value to remove that is gone (FreeIPA: AttrValueNotFound), or its whole attribute (ValidationError): the entry now
  const removing = options.delattr !== undefined;
  if (answer.error?.kind === "rpc" && answer.error.name === "ValidationError" && !removing) return fail(invalid);
  if (answer.error?.kind === "rpc" && (answer.error.name === "AttrValueNotFound" || answer.error.name === "ValidationError")) {
    const now = await readEntry(deps, bound.config, person.uid);
    return now && str(now.ipauniqueid) === bound.externalId ? ok(now) : fail("unavailable");
  }
  if (answer.error) {
    log.warn("FreeIPA write failed", { code: answer.error.code, name: answer.error.name });
    return fail("unavailable");
  }
  const entry = (answer.result as { result?: unknown } | null)?.result;
  // the client answers a write of the values FreeIPA already holds without an entry: nothing changed
  if (entry === null || entry === undefined) return ok(bound.entry);
  if (typeof entry !== "object") return fail("unavailable");
  const reached = entry as Entry;
  if (str(reached.ipauniqueid) !== bound.externalId) {
    log.error("A change of an own account reached another FreeIPA entry of the same username", { account: person.id });
    const back = undo?.(reached);
    if (back) {
      const undone = await deps.call(bound.config, "user_mod", [person.uid], back).catch(() => null);
      if (!undone || undone.error) log.error("Taking the change back from the other FreeIPA entry failed", { account: person.id });
    }
    return fail("unavailable");
  }
  return ok(reached);
};

/** The person's account after a write. */
const written = async (deps: MeDeps, result: MeResult<Entry>): Promise<MeResult<OwnAccount>> =>
  result.ok ? ok(await accountOf(deps, result.data)) : result;

/** One change of the person's account: under the account's lock, with the entry read inside it. */
const change = <T>(deps: MeDeps, person: Person, work: (bound: Bound) => Promise<MeResult<T>>): Promise<MeResult<T>> =>
  deps.lock(person, fail<T>("busy"), async (held) => {
    const bound = await bind(deps, person, held);
    return bound.ok ? work(bound.data) : { ok: false, error: bound.error };
  });

/** The person's own FreeIPA account. */
export const ownAccount = async (deps: MeDeps, person: Person): Promise<MeResult<OwnAccount>> => {
  const bound = await bind(deps, person, async () => true);
  return bound.ok ? ok(await accountOf(deps, bound.data.entry)) : bound;
};

/** Phone and address; an empty value removes it from the entry. */
export const updateContact = (deps: MeDeps, person: Person, contact: Contact): Promise<MeResult<OwnAccount>> =>
  change(deps, person, async (bound) => {
    const options = {
      telephonenumber: contact.phone,
      street: contact.address.street,
      postalcode: contact.address.postalCode,
      l: contact.address.city,
      st: contact.address.state,
    };
    return recorded("contact", person, await written(deps, await modify(deps, bound, person, options, "contact_invalid")));
  });

const keysOf = (entry: Entry) => sshKeysOf(entry).map((existing) => existing.key);
/** One key value added or removed by itself: FreeIPA changes the list it holds then, not a list read before. */
const keyValues = (keys: string[]) => keys.map((key) => `ipasshpubkey=${key}`);

/** Adds one SSH public key; a key the account already has is `key_exists`. */
export const addSshKey = async (deps: MeDeps, person: Person, key: string): Promise<MeResult<OwnAccount>> => {
  const added = key.trim().replace(/\s+/g, " ");
  if (bytes(added) > SSH_KEY_LIMITS.length || !SSH_KEY_PATTERN.test(added)) return fail("key_invalid");
  return change(deps, person, async (bound) => {
    const keys = keysOf(bound.entry);
    if (keys.some((existing) => keyBody(existing) === keyBody(added))) return fail("key_exists");
    const next = [...keys, added];
    if (next.length > SSH_KEY_LIMITS.keys || bytes(next.join("")) > SSH_KEY_LIMITS.total) return fail("too_many_keys");
    // a key that reached another entry leaves it again: only the value added, never one of that entry's own keys
    // with the same body and another comment
    const undo = (reached: Entry) => (keysOf(reached).includes(added) ? { delattr: keyValues([added]) } : null);
    const result = await modify(deps, bound, person, { addattr: keyValues([added]) }, "key_invalid", undo);
    return recorded("ssh_key.add", person, await written(deps, result), { key: keyBody(added).slice(0, 80) });
  });
};

/**
 * Removes every value with this type and body; one the account does not have leaves the account as it is. It succeeds
 * only once FreeIPA holds none of them: a value removed elsewhere in between refuses the whole removal, so the values
 * left are removed once more.
 */
export const removeSshKey = (deps: MeDeps, person: Person, key: string): Promise<MeResult<OwnAccount>> =>
  change(deps, person, async (bound) => {
    const left = (entry: Entry) => keysOf(entry).filter((existing) => keyBody(existing) === keyBody(key));
    if (left(bound.entry).length === 0) return ok(await accountOf(deps, bound.entry));
    let entry = bound.entry;
    for (let attempt = 0; attempt < 2 && left(entry).length > 0; attempt += 1) {
      const removed = await modify(deps, bound, person, { delattr: keyValues(left(entry)) }, "key_invalid");
      if (!removed.ok) return recorded("ssh_key.remove", person, fail<OwnAccount>(removed.error.code), { key: keyBody(key).slice(0, 80) });
      entry = removed.data;
    }
    const result: MeResult<Entry> = left(entry).length === 0 ? ok(entry) : fail("unavailable");
    return recorded("ssh_key.remove", person, await written(deps, result), { key: keyBody(key).slice(0, 80) });
  });

/**
 * Changes the password with the person's own FreeIPA session, so FreeIPA's password policy and history apply as to
 * the person. The caller ends the person's other sign-ins afterwards.
 */
export const changePassword = (
  deps: MeDeps,
  person: Person,
  input: { currentPassword: string; newPassword: string },
): Promise<MeResult<null>> =>
  change(deps, person, async (bound) => {
    const result = await (async (): Promise<MeResult<null>> => {
      let login: Awaited<ReturnType<MeDeps["login"]>>;
      try {
        login = await deps.login(bound.config, person.uid, input.currentPassword);
      } catch (error) {
        log.warn("FreeIPA password check failed", { error: error instanceof Error ? error.message : String(error) });
        return fail("unavailable");
      }
      if (login.status === "failed") return fail("wrong_password");
      if (login.status === "password_expired") return fail("password_expired");
      if (!(await bound.held())) return fail("busy");
      let answer: Answer;
      try {
        answer = await deps.call(bound.config, "user_mod", [person.uid], { userpassword: input.newPassword }, login.session);
      } catch (error) {
        log.warn("FreeIPA password change failed", { error: error instanceof Error ? error.message : String(error) });
        return fail("unavailable");
      }
      if (!answer.error) return ok(null);
      // FreeIPA's answer to the person's own write is its password policy (length, classes, history, minimum life), as
      // in Core's change; a missing entry or missing rights is no answer about the password
      if (answer.error.kind === "rpc" && answer.error.code !== 4001 && answer.error.code !== 4301) return fail("password_rejected");
      log.warn("FreeIPA password change failed", { code: answer.error.code, name: answer.error.name });
      return fail("unavailable");
    })();
    return recorded("password.change", person, result);
  });

/**
 * Core's copy of the extended account. A sync that read the entry before the write carries an earlier observation time
 * than one reserved after it, so the entry read now wins; `pending` leaves it to the next sync and says why in the log.
 */
const refreshCore = async (deps: MeDeps, bound: Bound, person: Person): Promise<"applied" | "pending"> => {
  const pending = (reason: string) => {
    log.warn("Core keeps the earlier expiry of an extended account until the next sync", { account: person.id, reason });
    return "pending" as const;
  };
  const status = await deps.source.status();
  if (!status.ok || !status.data.owned || !status.data.next) return pending("not_owner");
  const entry = await readEntry(deps, bound.config, person.uid);
  if (!entry || str(entry.ipauniqueid) !== bound.externalId) return pending("entry");
  const account = sourceAccountOf(entry, groupsOf(entry), scopeOf(bound.config));
  if (typeof account === "string") return pending(account);
  const stored = await deps.source.upsert({ observedAt: status.data.next.observedAt, account });
  if (!stored.ok) return pending(stored.error.code);
  if (stored.data.conflicts.length > 0) return pending(stored.data.conflicts[0]!.code);
  if (stored.data.accounts.created + stored.data.accounts.updated === 0) return pending("newer_observation");
  return "applied";
};

/** How long extending makes an account valid: to the end of the day, in UTC, `days` after `now`. */
export const extendedUntil = (now: Date, days: number) => {
  const until = new Date(now.getTime() + days * 86_400_000);
  until.setUTCHours(23, 59, 59, 0);
  return until;
};

/**
 * Extends the account by Core's FreeIPA account term from today, to the end of that day in UTC, when extending is on
 * and the account expires; an expiry already later stays. The account in Core follows at once.
 */
export const extendAccount = (deps: MeDeps, person: Person): Promise<MeResult<OwnAccount>> =>
  change(deps, person, async (bound) => {
    let core: "applied" | "pending" | null = null;
    const result = await (async (): Promise<MeResult<OwnAccount>> => {
      if (!(await deps.selfExtend())) return fail("extend_off");
      const account = sourceAccountOf(bound.entry, groupsOf(bound.entry), scopeOf(bound.config));
      if (account === "out_of_scope" || account === "skipped" || account.locked) return fail("not_eligible");
      const now = deps.now();
      if (account.expiresAt === null) return fail("never_expires");
      if (Date.parse(account.expiresAt) <= now.getTime()) return fail("not_eligible");
      const days = await deps.expiryDays();
      if (!days || days <= 0) return fail("never_expires");
      const until = extendedUntil(now, days);
      if (Date.parse(account.expiresAt) >= until.getTime()) return ok(await accountOf(deps, bound.entry));
      const extended = await modify(deps, bound, person, { krbprincipalexpiration: freeipa.util.toGeneralizedTime(until) }, "unavailable");
      if (!extended.ok) return extended;
      core = await refreshCore(deps, bound, person);
      return ok(await accountOf(deps, extended.data));
    })();
    return recorded("extend", person, result, core ? { core } : undefined);
  });
