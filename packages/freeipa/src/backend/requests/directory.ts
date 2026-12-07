import type { SourceAccount } from "@k2b/cloud/contracts";
import { freeipa } from "@k2b/cloud/server/services";
import { type FreeIpaConfig, getFreeIpaConfig, logger } from "@k2b/cloud/services";
import { groupsOf, scopeOf } from "../accounts/sign-in";
import { sourceAccountOf } from "../accounts/snapshot";

const log = logger("freeipa:requests");

type Raw = Record<string, unknown>;

/**
 * The directory entry of one request: its username, the marker the request wrote into the entry, and its unique ID once
 * known. Every write first reads the entry and acts only on the one this request created.
 */
export type Target = { handle: string; marker: string; externalId: string | null };

/** A new directory user for an approved request. */
export type NewEntry = {
  handle: string;
  marker: string;
  givenName: string;
  familyName: string;
  displayName: string;
  email: string;
  password: string;
  expiresAt: Date | null;
};

/** `fresh`: FreeIPA made the entry now, with the password; else an earlier approval of the request made it. */
export type Created = { kind: "created"; externalId: string; fresh: boolean } | { kind: "exists" } | { kind: "unavailable" };
export type Changed = "done" | "other" | "unavailable";
export type Provisioned =
  | { kind: "account"; account: SourceAccount }
  | { kind: "other" }
  | { kind: "out_of_scope" }
  | { kind: "unavailable" };

/**
 * What an approval writes in FreeIPA, with the application's service connection. The entry stays locked from its
 * creation until the approval's last step unlocks it, so a stop at any point leaves nothing anyone can sign in with.
 * `signal` ends a step at the approval's deadline.
 */
export type RequestDirectory = {
  /**
   * Creates the entry locked, with a temporary password that FreeIPA asks to change at first sign-in, marked with the
   * request. An entry with this name that an earlier approval of the same request created is taken as it is, with its
   * own password; any other is `exists`.
   */
  create: (entry: NewEntry, signal: AbortSignal) => Promise<Created>;
  /** Locks the request's entry and gives it a new temporary password, which FreeIPA asks to change at first sign-in. */
  prepare: (target: Target, password: string, signal: AbortSignal) => Promise<Changed>;
  /** Adds the request's entry to the source's base and realm groups and reads it back as an account of the source. */
  provision: (target: Target, signal: AbortSignal) => Promise<Provisioned>;
  /** Unlocks the request's entry: the approval's last step in FreeIPA. */
  unlock: (target: Target, signal: AbortSignal) => Promise<Changed>;
  /** Locks the request's entry; true when no entry of the request is open. Not bound to a deadline: it ends a failure. */
  lock: (target: Target) => Promise<boolean>;
};

type Call = (
  method: string,
  args: string[],
  options: Record<string, unknown>,
  signal?: AbortSignal,
) => ReturnType<typeof freeipa.client.call>;
export type Connection = { call: Call; config: FreeIpaConfig };
type Read = { kind: "entry"; entry: Raw } | { kind: "missing" | "other" | "unavailable" };

const connect = async (signal?: AbortSignal): Promise<Connection | null> => {
  const config = await getFreeIpaConfig();
  if (!config.enabled || !config.configured) return null;
  const ipaSession = await freeipa.session.getServiceSession({
    url: config.url,
    serviceUser: config.serviceUser,
    servicePassword: config.servicePassword,
    signal,
  });
  return {
    config,
    call: (method, args, options, callSignal) =>
      freeipa.client.call({ url: config.url, ipaSession, method, args, options, signal: callSignal }),
  };
};

const failed = (what: string, response: Awaited<ReturnType<Call>>) => {
  if (response.error) log.warn(`FreeIPA ${what} failed`, { code: response.error.code, name: response.error.name });
  return !!response.error;
};

/** The directory steps over a connection; the application uses its service connection, tests a recorded one. */
export const directoryWith = (open: (signal?: AbortSignal) => Promise<Connection | null>): RequestDirectory => {
  /** Runs one step; a missing connection, a connection or answer error, or the deadline is the step's `unavailable`. */
  const step = async <T>(what: string, unavailable: T, signal: AbortSignal | undefined, run: (connection: Connection) => Promise<T>) => {
    try {
      const connection = await open(signal);
      return connection ? await run(connection) : unavailable;
    } catch (error) {
      log.warn(`FreeIPA ${what} failed`, { error: error instanceof Error ? error.message : String(error) });
      return unavailable;
    }
  };

  /** The entry with the target's name, when it carries the request's marker and, once known, its unique ID. */
  const read = async (call: Call, target: Target, signal?: AbortSignal): Promise<Read> => {
    const response = await call("user_show", [target.handle], { all: true }, signal);
    if (response.error?.kind === "rpc" && response.error.name === "NotFound") return { kind: "missing" };
    const entry = (response.result as { result?: unknown } | null)?.result;
    if (failed("user_show", response) || !entry || typeof entry !== "object") return { kind: "unavailable" };
    const raw = entry as Raw;
    const ours =
      freeipa.util.str(raw.description) === target.marker &&
      (target.externalId === null || freeipa.util.str(raw.ipauniqueid) === target.externalId);
    return ours ? { kind: "entry", entry: raw } : { kind: "other" };
  };
  const notOurs = (found: Read): Changed => (found.kind === "unavailable" ? "unavailable" : "other");
  const disable = async (call: Call, handle: string, signal?: AbortSignal) => {
    const disabled = await call("user_disable", [handle], {}, signal);
    return disabled.error?.name === "AlreadyInactive" || !failed("user_disable", disabled);
  };

  return {
    create: (entry, signal) =>
      step<Created>("user_add", { kind: "unavailable" }, signal, async ({ call }) => {
        const response = await call(
          "user_add",
          [entry.handle],
          {
            givenname: entry.givenName,
            sn: entry.familyName,
            cn: entry.displayName,
            displayname: entry.displayName,
            mail: entry.email,
            userpassword: entry.password,
            nsaccountlock: true,
            setattr: [`description=${entry.marker}`],
            ...(entry.expiresAt ? { krbprincipalexpiration: freeipa.util.toGeneralizedTime(entry.expiresAt) } : {}),
            all: true,
          },
          signal,
        );
        if (response.error?.kind === "rpc" && response.error.name === "DuplicateEntry") {
          // An earlier attempt may have created it and stopped before it stored the ID.
          const found = await read(call, { handle: entry.handle, marker: entry.marker, externalId: null }, signal);
          if (found.kind === "entry") return { kind: "created", externalId: freeipa.util.str(found.entry.ipauniqueid), fresh: false };
          return found.kind === "unavailable" ? { kind: "unavailable" } : { kind: "exists" };
        }
        if (failed("user_add", response)) return { kind: "unavailable" };
        const externalId = freeipa.util.str((response.result as { result?: Raw } | null)?.result?.ipauniqueid);
        if (externalId) return { kind: "created", externalId, fresh: true };
        log.warn("FreeIPA created a user without returning its unique ID", { handle: entry.handle });
        return { kind: "unavailable" };
      }),
    prepare: (target, password, signal) =>
      step<Changed>("user_mod", "unavailable", signal, async ({ call }) => {
        const found = await read(call, target, signal);
        if (found.kind !== "entry") return notOurs(found);
        // Locked before the password changes, and again by the write that sets it: an entry with a password nobody was
        // told never stays open, also when the entry was replaced meanwhile or this write lands after a later approval.
        if (!(await disable(call, target.handle, signal))) return "unavailable";
        const changed = await call("user_mod", [target.handle], { userpassword: password, nsaccountlock: true, all: true }, signal);
        if (failed("user_mod", changed)) return "unavailable";
        // FreeIPA names users only by their username and has no conditional write. Only a FreeIPA administrator can
        // replace the entry between the read and the write, and the answer shows it.
        const written = (changed.result as { result?: Raw } | null)?.result;
        if (freeipa.util.str(written?.ipauniqueid) === target.externalId) return "done";
        log.error("FreeIPA replaced a request's entry during its approval", { handle: target.handle });
        return "other";
      }),
    provision: (target, signal) =>
      step<Provisioned>("group_add_member", { kind: "unavailable" }, signal, async ({ call, config }) => {
        // Checked before any group is granted: a different entry with the name gets nothing.
        const before = await read(call, target, signal);
        if (before.kind !== "entry") return { kind: before.kind === "unavailable" ? "unavailable" : "other" };
        // A request is for a full user: the groups Core's own approval used, and those that bring the entry into scope.
        const wanted = [...new Set([...config.groupsBaseSync, ...config.groupsBaseIpaRealm])];
        for (const [index, group] of wanted.entries()) {
          // Read again before each further group: a replacement gets no more than the groups already sent.
          const current = index === 0 ? before : await read(call, target, signal);
          if (current.kind !== "entry") return { kind: current.kind === "unavailable" ? "unavailable" : "other" };
          if (failed("group_add_member", await call("group_add_member", [group], { user: [target.handle] }, signal)))
            return { kind: "unavailable" };
        }
        const found = await read(call, target, signal);
        if (found.kind !== "entry") return { kind: found.kind === "unavailable" ? "unavailable" : "other" };
        // FreeIPA can report a failed membership inside a successful answer; the entry's groups tell.
        const groups = groupsOf(found.entry);
        if (!wanted.every((group) => groups.has(group))) {
          log.warn("FreeIPA did not add the user to every group", { handle: target.handle });
          return { kind: "unavailable" };
        }
        const account = sourceAccountOf(found.entry, groups, scopeOf(config));
        return typeof account === "string" ? { kind: "out_of_scope" } : { kind: "account", account };
      }),
    unlock: (target, signal) =>
      step<Changed>("user_enable", "unavailable", signal, async ({ call }) => {
        const found = await read(call, target, signal);
        if (found.kind !== "entry") return notOurs(found);
        const enabled = await call("user_enable", [target.handle], {}, signal);
        // Enabling an entry that is not locked answers AlreadyActive: the entry is open either way.
        return enabled.error?.name === "AlreadyActive" || !failed("user_enable", enabled) ? "done" : "unavailable";
      }),
    lock: (target) =>
      step("user_disable", false, undefined, async ({ call }) => {
        const found = await read(call, target);
        if (found.kind === "unavailable") return false;
        // No entry of this request: nothing of it to lock, and another entry is not this request's to touch.
        return found.kind !== "entry" || (await disable(call, target.handle));
      }),
  };
};

export const requestDirectory = directoryWith(connect);
