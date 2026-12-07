import { freeipa } from "@k2b/cloud/server/services";
import { accountSource, audit, type FreeIpaConfig, getFreeIpaConfig, logger, settings } from "@k2b/cloud/services";
import { groupsOf, scopeOf } from "../accounts/sign-in";
import { sourceAccountOf } from "../accounts/snapshot";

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
  | "not_eligible";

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
};

export type MeError = { code: MeErrorCode; message: string; status: number };
export type MeResult<T> = { ok: true; data: T } | { ok: false; error: MeError };

const ok = <T>(data: T): MeResult<T> => ({ ok: true, data });
const fail = <T>(code: MeErrorCode): MeResult<T> => ({ ok: false, error: { code, message: code, status: STATUS[code] } });

/**
 * One user_mod carries the whole key list, so the number of keys and the size of each bound a request: 100 keys of at
 * most 8 KiB (an RSA key of 16,384 bits is under 3 KiB) stay below one MiB.
 */
export const SSH_KEY_LIMITS = { keys: 100, length: 8192 } as const;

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
  selfExtend: async () => (await settings.get<boolean>("freeipa.self_extend")) !== false,
  expiryDays: () => settings.get<number | null>("user.account.ipa_expires_days"),
  now: () => new Date(),
};

type Bound = { config: FreeIpaConfig; entry: Entry; observedAt: string };

const str = (value: unknown) => freeipa.util.str(value);
const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]).filter((v): v is string => typeof v === "string");

/** An answer that changed nothing is no failure: FreeIPA refuses a write of the values it already holds. */
const unchanged = (answer: Answer) => answer.error?.kind === "rpc" && answer.error.name === "EmptyModlist";

/**
 * The person's FreeIPA entry, while this application owns the source: read by the person's username and accepted only
 * when Core binds that entry's unique ID to this very account. Another account's entry with the same name is never read
 * or written.
 */
const bind = async (deps: MeDeps, person: Person): Promise<MeResult<Bound>> => {
  if (person.provider !== "ipa") return fail("not_freeipa");
  const status = await deps.source.status();
  if (!status.ok) return fail(status.error.code === "account_source_not_declared" ? "not_owner" : "unavailable");
  if (!status.data.owned || !status.data.next) return fail("not_owner");
  const config = await deps.config();
  if (!config) return fail("unavailable");
  let answer: Answer;
  try {
    answer = await deps.call(config, "user_show", [person.uid], { all: true });
  } catch (error) {
    log.warn("FreeIPA entry lookup failed", { error: error instanceof Error ? error.message : String(error) });
    return fail("unavailable");
  }
  if (answer.error?.kind === "rpc" && answer.error.name === "NotFound") return fail("not_freeipa");
  const entry = (answer.result as { result?: unknown } | null)?.result;
  if (answer.error || !entry || typeof entry !== "object") return fail("unavailable");
  const externalId = str((entry as Entry).ipauniqueid);
  if (!externalId) return fail("not_freeipa");
  const owner = await deps.source.accountOf({ externalId });
  if (!owner.ok) return fail("unavailable");
  if (owner.data.account !== person.id) return fail("not_freeipa");
  return ok({ config, entry: entry as Entry, observedAt: status.data.next.observedAt });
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

/** A write with the service connection and the account's state after it; FreeIPA's refusal of a value is `invalid`. */
const write = async (
  deps: MeDeps,
  bound: Bound,
  person: Person,
  options: Record<string, unknown>,
  invalid: MeErrorCode,
): Promise<MeResult<OwnAccount>> => {
  let answer: Answer;
  try {
    answer = await deps.call(bound.config, "user_mod", [person.uid], { ...options, all: true });
  } catch (error) {
    log.warn("FreeIPA write failed", { error: error instanceof Error ? error.message : String(error) });
    return fail("unavailable");
  }
  if (unchanged(answer)) return ok(await accountOf(deps, bound.entry));
  if (answer.error?.kind === "rpc" && answer.error.name === "ValidationError") return fail(invalid);
  const entry = (answer.result as { result?: unknown } | null)?.result;
  if (answer.error || !entry || typeof entry !== "object") {
    if (answer.error) log.warn("FreeIPA write failed", { code: answer.error.code, name: answer.error.name });
    return fail("unavailable");
  }
  return ok(await accountOf(deps, entry as Entry));
};

/** The person's own FreeIPA account. */
export const ownAccount = async (deps: MeDeps, person: Person): Promise<MeResult<OwnAccount>> => {
  const bound = await bind(deps, person);
  return bound.ok ? ok(await accountOf(deps, bound.data.entry)) : bound;
};

/** Phone and address; an empty value removes it from the entry. */
export const updateContact = async (deps: MeDeps, person: Person, contact: Contact): Promise<MeResult<OwnAccount>> => {
  const bound = await bind(deps, person);
  if (!bound.ok) return bound;
  const result = await write(
    deps,
    bound.data,
    person,
    {
      telephonenumber: contact.phone,
      street: contact.address.street,
      postalcode: contact.address.postalCode,
      l: contact.address.city,
      st: contact.address.state,
    },
    "contact_invalid",
  );
  return recorded("contact", person, result);
};

const writeKeys = async (deps: MeDeps, bound: Bound, person: Person, keys: string[]) =>
  write(deps, bound, person, { ipasshpubkey: keys.length > 0 ? keys : "" }, "key_invalid");

/** Adds one SSH public key; a key the account already has is `key_exists`. */
export const addSshKey = async (deps: MeDeps, person: Person, key: string): Promise<MeResult<OwnAccount>> => {
  const trimmed = key.trim().replace(/\s+/g, " ");
  if (trimmed.length > SSH_KEY_LIMITS.length || !SSH_KEY_PATTERN.test(trimmed)) return fail("key_invalid");
  const bound = await bind(deps, person);
  if (!bound.ok) return bound;
  const keys = sshKeysOf(bound.data.entry).map((existing) => existing.key);
  if (keys.some((existing) => keyBody(existing) === keyBody(trimmed))) return fail("key_exists");
  if (keys.length >= SSH_KEY_LIMITS.keys) return fail("too_many_keys");
  return recorded("ssh_key.add", person, await writeKeys(deps, bound.data, person, [...keys, trimmed]), {
    key: keyBody(trimmed).slice(0, 80),
  });
};

/** Removes the key with this type and body; one the account does not have leaves the account as it is. */
export const removeSshKey = async (deps: MeDeps, person: Person, key: string): Promise<MeResult<OwnAccount>> => {
  const bound = await bind(deps, person);
  if (!bound.ok) return bound;
  const keys = sshKeysOf(bound.data.entry).map((existing) => existing.key);
  const kept = keys.filter((existing) => keyBody(existing) !== keyBody(key));
  if (kept.length === keys.length) return ok(await accountOf(deps, bound.data.entry));
  return recorded("ssh_key.remove", person, await writeKeys(deps, bound.data, person, kept), { key: keyBody(key).slice(0, 80) });
};

/**
 * Changes the password with the person's own FreeIPA session, so FreeIPA's password policy and history apply as to
 * the person. The caller ends the person's other sign-ins afterwards.
 */
export const changePassword = async (
  deps: MeDeps,
  person: Person,
  input: { currentPassword: string; newPassword: string },
): Promise<MeResult<null>> => {
  const bound = await bind(deps, person);
  if (!bound.ok) return bound;
  const result = await (async (): Promise<MeResult<null>> => {
    let login: Awaited<ReturnType<MeDeps["login"]>>;
    try {
      login = await deps.login(bound.data.config, person.uid, input.currentPassword);
    } catch (error) {
      log.warn("FreeIPA password check failed", { error: error instanceof Error ? error.message : String(error) });
      return fail("unavailable");
    }
    if (login.status === "failed") return fail("wrong_password");
    if (login.status === "password_expired") return fail("password_expired");
    let answer: Answer;
    try {
      answer = await deps.call(bound.data.config, "user_mod", [person.uid], { userpassword: input.newPassword }, login.session);
    } catch (error) {
      log.warn("FreeIPA password change failed", { error: error instanceof Error ? error.message : String(error) });
      return fail("unavailable");
    }
    if (!answer.error) return ok(null);
    // FreeIPA's answer to the person's own write is its password policy (length, classes, history, minimum life), as in
    // Core's change; a missing entry or missing rights is no answer about the password
    if (answer.error.kind === "rpc" && answer.error.code !== 4001 && answer.error.code !== 4301) return fail("password_rejected");
    log.warn("FreeIPA password change failed", { code: answer.error.code, name: answer.error.name });
    return fail("unavailable");
  })();
  return recorded("password.change", person, result);
};

/**
 * Extends the account by Core's FreeIPA account term from today, to the end of that day in UTC, when extending is on
 * and the account expires; an expiry already later stays. The account in Core follows at once.
 */
export const extendAccount = async (deps: MeDeps, person: Person): Promise<MeResult<OwnAccount>> => {
  const bound = await bind(deps, person);
  if (!bound.ok) return bound;
  const result = await (async (): Promise<MeResult<OwnAccount>> => {
    if (!(await deps.selfExtend())) return fail("extend_off");
    const { config, entry, observedAt } = bound.data;
    const account = sourceAccountOf(entry, groupsOf(entry), scopeOf(config));
    if (account === "out_of_scope" || account === "skipped" || account.locked) return fail("not_eligible");
    const now = deps.now();
    if (account.expiresAt === null) return fail("never_expires");
    if (Date.parse(account.expiresAt) <= now.getTime()) return fail("not_eligible");
    const days = await deps.expiryDays();
    if (!days || days <= 0) return fail("never_expires");
    const until = new Date(now.getTime() + days * 86_400_000);
    until.setUTCHours(23, 59, 59, 0);
    if (Date.parse(account.expiresAt) >= until.getTime()) return ok(await accountOf(deps, entry));
    const written = await write(deps, bound.data, person, { krbprincipalexpiration: freeipa.util.toGeneralizedTime(until) }, "unavailable");
    if (!written.ok) return written;
    // Core's expiry reminders and checks read the account in Core; a failed refresh waits for the next sync
    const stored = await deps.source.upsert({ observedAt, account: { ...account, expiresAt: until.toISOString() } });
    if (!stored.ok || stored.data.conflicts.length > 0)
      log.warn("Core did not store the extended account", { code: stored.ok ? stored.data.conflicts[0]?.code : stored.error.code });
    return written;
  })();
  return recorded("extend", person, result);
};
