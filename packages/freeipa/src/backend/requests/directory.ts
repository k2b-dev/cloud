import { freeipa } from "@k2b/cloud/server/services";
import { getFreeIpaConfig, logger } from "@k2b/cloud/services";

const log = logger("freeipa:requests");

/** A new directory user for an approved request. */
export type NewEntry = {
  handle: string;
  givenName: string;
  familyName: string;
  displayName: string;
  email: string;
  password: string;
  expiresAt: Date | null;
};

export type Created = { kind: "created"; externalId: string } | { kind: "exists" } | { kind: "unavailable" };

/** What an approval writes in FreeIPA, with the application's service connection. */
export type RequestDirectory = {
  /** Creates the entry with a temporary password, which FreeIPA asks to change at the first sign-in. */
  create: (entry: NewEntry) => Promise<Created>;
  /** For an entry an earlier attempt created: a new temporary password, and the entry unlocked again. */
  reopen: (handle: string, password: string) => Promise<boolean>;
  /** Locks an entry whose account Core did not accept, so nobody signs in with it until an administrator decides. */
  lock: (handle: string) => Promise<boolean>;
};

type Call = (method: string, args: string[], options: Record<string, unknown>) => ReturnType<typeof freeipa.client.call>;

const connect = async (): Promise<Call | null> => {
  const config = await getFreeIpaConfig();
  if (!config.enabled || !config.configured) return null;
  const ipaSession = await freeipa.session.getServiceSession({
    url: config.url,
    serviceUser: config.serviceUser,
    servicePassword: config.servicePassword,
  });
  return (method, args, options) => freeipa.client.call({ url: config.url, ipaSession, method, args, options });
};

/** Runs one write; a connection or answer error is reported as `false`, with the message in the log only. */
const write = async (what: string, run: (call: Call) => Promise<boolean>): Promise<boolean> => {
  try {
    const call = await connect();
    return call ? await run(call) : false;
  } catch (error) {
    log.warn(`FreeIPA ${what} failed`, { error: error instanceof Error ? error.message : String(error) });
    return false;
  }
};

const succeeded = async (what: string, response: Awaited<ReturnType<Call>>) => {
  if (response.error) log.warn(`FreeIPA ${what} failed`, { code: response.error.code, name: response.error.name });
  return !response.error;
};

export const requestDirectory: RequestDirectory = {
  create: async (entry) => {
    let created: Created = { kind: "unavailable" };
    await write("user_add", async (call) => {
      const response = await call("user_add", [entry.handle], {
        givenname: entry.givenName,
        sn: entry.familyName,
        cn: entry.displayName,
        displayname: entry.displayName,
        mail: entry.email,
        userpassword: entry.password,
        ...(entry.expiresAt ? { krbprincipalexpiration: freeipa.util.toGeneralizedTime(entry.expiresAt) } : {}),
        all: true,
      });
      if (response.error?.kind === "rpc" && response.error.name === "DuplicateEntry") {
        created = { kind: "exists" };
        return false;
      }
      if (!(await succeeded("user_add", response))) return false;
      const result = (response.result as { result?: Record<string, unknown> } | null)?.result;
      const externalId = freeipa.util.str(result?.ipauniqueid);
      if (externalId) created = { kind: "created", externalId };
      else log.warn("FreeIPA created a user without returning its unique ID", { handle: entry.handle });
      return !!externalId;
    });
    return created;
  },
  reopen: (handle, password) =>
    write("user_mod", async (call) => {
      if (!(await succeeded("user_mod", await call("user_mod", [handle], { userpassword: password })))) return false;
      const enabled = await call("user_enable", [handle], {});
      // Enabling an entry that is not locked answers AlreadyActive: the entry is open either way.
      return enabled.error?.name === "AlreadyActive" || (await succeeded("user_enable", enabled));
    }),
  lock: (handle) =>
    write("user_disable", async (call) => {
      const disabled = await call("user_disable", [handle], {});
      return disabled.error?.name === "AlreadyInactive" || (await succeeded("user_disable", disabled));
    }),
};
