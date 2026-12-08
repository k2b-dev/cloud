import type {
  AccountSourceChangeExpiredData,
  AccountSourceChangeExpiredInput,
  AccountSourceVerifyData,
  AccountSourceVerifyInput,
} from "@k2b/cloud/contracts";
import { freeipa } from "@k2b/cloud/server/services";
import { accountSource, type FreeIpaConfig, getFreeIpaConfig, ipa, logger } from "@k2b/cloud/services";
import { type SnapshotScope, sourceAccountOf } from "./snapshot";

const log = logger("freeipa:sign-in");
const unavailable = { outcome: "unavailable" } as const;

type Entry = Record<string, unknown>;
type Lookup = { kind: "entry"; entry: Entry } | { kind: "missing" } | { kind: "unavailable" };

/** What the checks use: Core's FreeIPA connection and settings, and Core's account-source contract. */
export type SignInDeps = {
  /** The connection settings, or null while FreeIPA is disabled or incomplete. */
  config: () => Promise<FreeIpaConfig | null>;
  login: (config: FreeIpaConfig, handle: string, password: string, signal?: AbortSignal) => ReturnType<typeof freeipa.session.login>;
  readEntry: (config: FreeIpaConfig, handle: string, signal?: AbortSignal) => Promise<Lookup>;
  changeExpired: typeof ipa.auth.changeExpiredPasswordAsOwner;
  source: Pick<typeof accountSource, "status" | "upsert">;
};

/** The directory entry of `handle`, read with Core's FreeIPA service connection. */
const readEntry = async (config: FreeIpaConfig, handle: string, signal?: AbortSignal): Promise<Lookup> => {
  try {
    const ipaSession = await freeipa.session.getServiceSession({
      url: config.url,
      serviceUser: config.serviceUser,
      servicePassword: config.servicePassword,
      signal,
    });
    const response = await freeipa.client.call({
      url: config.url,
      ipaSession,
      method: "user_show",
      args: [handle],
      options: { all: true },
      signal,
    });
    if (response.error?.kind === "rpc" && response.error.code === 4001 && response.error.name === "NotFound") return { kind: "missing" };
    const entry = (response.result as { result?: unknown } | null)?.result;
    if (response.error || !entry || typeof entry !== "object") return { kind: "unavailable" };
    return { kind: "entry", entry: entry as Entry };
  } catch (error) {
    log.warn("FreeIPA entry lookup failed", { error: error instanceof Error ? error.message : String(error) });
    return { kind: "unavailable" };
  }
};

const defaultDeps: SignInDeps = {
  config: async () => {
    const config = await getFreeIpaConfig();
    return config.enabled && config.configured ? config : null;
  },
  login: (config, handle, password, signal) => freeipa.session.login({ url: config.url, username: handle, password, signal }),
  readEntry,
  // The application owns the source when it runs this; Core's own directory operations refuse then.
  changeExpired: (params) => ipa.auth.changeExpiredPasswordAsOwner(params),
  source: accountSource,
};

/** Every group of the entry, direct and through nesting, as FreeIPA resolves it. */
export const groupsOf = (entry: Entry): Set<string> => {
  const names = (value: unknown) => (Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : []);
  return new Set([...names(entry.memberof_group), ...names(entry.memberofindirect_group)]);
};

export const scopeOf = (config: FreeIpaConfig): SnapshotScope => ({
  baseGroups: config.groupsBaseSync,
  realmGroups: config.groupsBaseIpaRealm,
  excludedGroups: config.groupsExcluded,
  adminGroups: config.adminGroups,
});

/** The entry must be the one Core stored for the account, when it stored one. */
const isBound = (entry: Entry, externalId: string | null) => externalId === null || freeipa.util.str(entry.ipauniqueid) === externalId;

/** The account of a bound entry, or why it may not sign in: outside the scope, locked, or expired. */
const eligible = (entry: Entry, config: FreeIpaConfig) => {
  const account = sourceAccountOf(entry, groupsOf(entry), scopeOf(config));
  if (account === "out_of_scope" || account === "skipped") return "invalid" as const;
  if (account.locked) return "locked" as const;
  if (account.expiresAt !== null && Date.parse(account.expiresAt) <= Date.now()) return "expired" as const;
  return account;
};

/**
 * Core's sign-in check: the password, the account's fixed directory entry, its lock, expiry and scope. A passing check
 * refreshes the account in Core with an observation reserved before the read. Fixed outcomes only.
 */
export const verifySignIn = async (
  input: AccountSourceVerifyInput,
  signal?: AbortSignal,
  deps: SignInDeps = defaultDeps,
): Promise<AccountSourceVerifyData> => {
  const config = await deps.config();
  if (!config) return unavailable;
  // Asked before the read, so the refresh is ordered against every snapshot like a snapshot itself.
  const status = await deps.source.status();
  if (!status.ok || !status.data.next) return unavailable;
  let login: Awaited<ReturnType<SignInDeps["login"]>>;
  try {
    login = await deps.login(config, input.handle, input.password, signal);
  } catch (error) {
    log.warn("FreeIPA password check failed", { error: error instanceof Error ? error.message : String(error) });
    return unavailable;
  }
  if (login.status === "failed") return { outcome: "invalid" };
  const lookup = await deps.readEntry(config, input.handle, signal);
  if (lookup.kind === "unavailable") return unavailable;
  if (lookup.kind === "missing" || !isBound(lookup.entry, input.externalId)) return { outcome: "invalid" };
  // Only an account that may sign in learns that its password expired.
  const account = eligible(lookup.entry, config);
  if (typeof account === "string") return { outcome: account };
  if (login.status === "password_expired") return { outcome: "password_expired" };

  const stored = await deps.source.upsert({ observedAt: status.data.next.observedAt, account });
  if (!stored.ok || stored.data.conflicts.length > 0) {
    log.warn("Core did not store the signed-in account", { code: stored.ok ? stored.data.conflicts[0]?.code : stored.error.code });
    return unavailable;
  }
  return { outcome: "ok", externalId: account.externalId };
};

/** Replaces an expired password of the account's fixed directory entry; the source's password policy applies. */
export const changeExpiredPassword = async (
  input: AccountSourceChangeExpiredInput,
  signal?: AbortSignal,
  deps: SignInDeps = defaultDeps,
): Promise<AccountSourceChangeExpiredData> => {
  const config = await deps.config();
  if (!config) return unavailable;
  const lookup = await deps.readEntry(config, input.handle, signal);
  if (lookup.kind === "unavailable") return unavailable;
  if (lookup.kind === "missing" || !isBound(lookup.entry, input.externalId)) return { outcome: "invalid" };
  // The same eligibility as a sign-in; an expired account cannot change its password, like a locked one.
  const account = eligible(lookup.entry, config);
  if (account === "invalid") return { outcome: "invalid" };
  if (typeof account === "string") return { outcome: "locked" };
  if (signal?.aborted) return unavailable;
  const changed = await deps.changeExpired({
    username: input.handle,
    currentPassword: input.password,
    newPassword: input.newPassword,
    ...(signal ? { signal } : {}),
  });
  if (changed.ok) return { outcome: "ok" };
  if (changed.status === 401) return { outcome: "invalid" };
  if (changed.status === 400) return { outcome: "rejected" };
  return unavailable;
};
