import type { MutationResult } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { getFreeIpaTls } from "../../server/services/freeipa/tls";
import { FreeIpaTransportError, isFreeIpaUpstreamStatus, readFreeIpaErrorBody } from "../../server/services/freeipa/transport";
import { ownerPasswordChange, runDirectoryOperation } from "../account-source/operations";
import { getFreeIpaConfig } from "../freeipa-config";
import { logger } from "../logging";

const log = logger("ipa:auth");

const getEnabledConfig = async (): Promise<MutationResult<{ url: string; serviceUser: string; servicePassword: string }>> => {
  const config = await getFreeIpaConfig();
  if (!config.enabled) {
    return { ok: false, error: "FreeIPA is disabled.", status: 400 };
  }
  if (!config.configured) {
    return { ok: false, error: `FreeIPA is enabled but not fully configured. Missing: ${config.missingSettings.join(", ")}.`, status: 500 };
  }
  return {
    ok: true,
    data: {
      url: config.url,
      serviceUser: config.serviceUser,
      servicePassword: config.servicePassword,
    },
  };
};

const normalizePasswordChangeText = (value: string): string =>
  value
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const extractPasswordPolicyMessage = (policyError: string | null, body: string): string | null => {
  const headerMessage = normalizePasswordChangeText(policyError ?? "");
  if (headerMessage) return headerMessage;

  const normalized = normalizePasswordChangeText(body);
  const policyMatch = normalized.match(/policy-error[^:]*:\s*(.+)$/i);
  if (policyMatch?.[1]) return policyMatch[1].trim();

  if (/password|policy|quality|history|complexity|character|length|short|reuse/i.test(normalized)) {
    return normalized.slice(0, 240);
  }
  return null;
};

const isCurrentPasswordFailure = (pwchangeResult: string | null, body: string): boolean => {
  const haystack = `${pwchangeResult ?? ""} ${normalizePasswordChangeText(body)}`.toLowerCase();
  return (
    haystack.includes("invalid credentials") ||
    haystack.includes("authentication failed") ||
    haystack.includes("current password is incorrect") ||
    haystack.includes("old password is incorrect") ||
    haystack.includes("incorrect current password") ||
    haystack.includes("incorrect old password")
  );
};

const mapPasswordChangeFailure = (params: {
  status: number;
  pwchangeResult: string | null;
  policyError: string | null;
  body: string;
}): Extract<MutationResult<void>, { ok: false }> => {
  const policyMessage = extractPasswordPolicyMessage(params.policyError, params.body);
  if (params.pwchangeResult === "policy-error" || normalizePasswordChangeText(params.policyError ?? "")) {
    return {
      ok: false,
      error: policyMessage ?? "FreeIPA rejected the new password. Choose a different password and try again.",
      status: 400,
    };
  }

  if (isCurrentPasswordFailure(params.pwchangeResult, params.body)) {
    return { ok: false, error: "Current password is incorrect.", status: 401 };
  }

  if (policyMessage) {
    return { ok: false, error: policyMessage, status: 400 };
  }

  return {
    ok: false,
    error: "FreeIPA rejected the new password. Choose a different password and try again.",
    status: params.status >= 500 ? 500 : 400,
  };
};

// ==========================
// Login
// ==========================

export type LoginResult = { status: "success"; session: string } | { status: "password_expired" } | { status: "failed" };
export type IpaPasswordChangeResult = MutationResult<void> | { ok: false; error: string; status: 503 };
export const login = async (username: string, password: string): Promise<LoginResult> => {
  const config = await getEnabledConfig();
  if (!config.ok) return { status: "failed" };
  return freeipa.session.login({ url: config.data.url, username, password });
};

export const getServiceSession = async (): Promise<string> => {
  const config = await getEnabledConfig();
  if (!config.ok) {
    throw new Error(config.error);
  }
  return freeipa.session.getServiceSession({
    url: config.data.url,
    serviceUser: config.data.serviceUser,
    servicePassword: config.data.servicePassword,
  });
};

// ==========================
// Change Password (for expired passwords, no session required)
// ==========================

type ExpiredPasswordParams = {
  username: string;
  currentPassword: string;
  newPassword: string;
  /** Cancels the request; a cancelled change reports FreeIPA as unavailable. */
  signal?: AbortSignal;
};

/** The request to FreeIPA's password change endpoint, which works without a session, and how its answer reads. */
const expiredPasswordRequest = async (url: string, params: ExpiredPasswordParams) => ({
  init: {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: `${freeipa.client.baseUrl(url)}/ipa`,
      Accept: "text/plain",
    },
    body: new URLSearchParams({
      user: params.username,
      old_password: params.currentPassword,
      new_password: params.newPassword,
    }),
    tls: await getFreeIpaTls(),
  } satisfies BunFetchRequestInit,
  consume: async (res: Response): Promise<IpaPasswordChangeResult> => {
    // FreeIPA returns X-IPA-Pwchange-Result header
    const pwchangeResult = res.headers.get("X-IPA-Pwchange-Result");
    if (!res.ok || pwchangeResult !== "ok") {
      const policyError = res.headers.get("X-IPA-Pwchange-Policy-Error");
      const body = (await readFreeIpaErrorBody(res)).text;
      if (isFreeIpaUpstreamStatus(res.status)) {
        return { ok: false, error: `FreeIPA returned HTTP ${res.status}`, status: 503 };
      }
      const failure = mapPasswordChangeFailure({ status: res.status, pwchangeResult, policyError, body });
      log.warn("FreeIPA password change failed", {
        status: res.status,
        pwchangeResult,
        mappedStatus: failure.status,
      });
      return failure;
    }

    await res.body?.cancel().catch(() => undefined);
    return { ok: true, data: undefined };
  },
});

const transportFailure = (error: unknown): IpaPasswordChangeResult => {
  if (error instanceof FreeIpaTransportError) return { ok: false, error: error.message, status: 503 };
  throw error;
};

/**
 * Change an expired or temporary password using FreeIPA's password change endpoint, as Core's directory operation.
 * This endpoint works without an active session. An account Cloud knows is claimed as itself; a name Cloud does not
 * know yet is claimed as a name until FreeIPA answered.
 */
export const changeExpiredPassword = async (params: ExpiredPasswordParams): Promise<IpaPasswordChangeResult> => {
  const config = await getEnabledConfig();
  if (!config.ok) return config;
  const [account] = await sql<{ id: string }[]>`SELECT id FROM auth.users
    WHERE provider = 'ipa' AND lower(btrim(uid)) = lower(btrim(${params.username}))`;
  const request = await expiredPasswordRequest(config.data.url, params);
  try {
    return await runDirectoryOperation<void, void>(
      {
        operation: "change_expired_password",
        keys: [account ? `account:${account.id}` : `name:${params.username}`],
        calls: 1,
        signal: params.signal,
      },
      {
        remote: (directory) => directory.changePassword(config.data.url, request.init, request.consume),
        commit: async () => ({ ok: true, data: undefined }),
      },
    );
  } catch (error) {
    return transportFailure(error);
  }
};

/**
 * The same change for the application that owns the FreeIPA source, such as its sign-in capability: outside Core's
 * directory operations (see `ownerPasswordChange`). Refused with 409 while Core still owns the source.
 */
export const changeExpiredPasswordAsOwner = async (params: ExpiredPasswordParams): Promise<IpaPasswordChangeResult> => {
  const config = await getEnabledConfig();
  if (!config.ok) return config;
  const request = await expiredPasswordRequest(config.data.url, params);
  try {
    return (
      (await ownerPasswordChange(config.data.url, request.init, request.consume, params.signal)) ?? {
        ok: false,
        error: "Core still owns the FreeIPA accounts.",
        status: 409,
      }
    );
  } catch (error) {
    return transportFailure(error);
  }
};

export const __ipaAuthTest = {
  mapPasswordChangeFailure,
};

// ==========================
// Change Password (with session, for authenticated users)
// ==========================

/**
 * Change password for an authenticated user using their session.
 */
export const changePassword = async (params: {
  ipaSession: string;
  /** The account's ID. */
  id: string;
  uid: string;
  newPassword: string;
}): Promise<MutationResult<void>> => {
  const { ipaSession, uid, newPassword } = params;
  const config = await getEnabledConfig();
  if (!config.ok) return config;

  return runDirectoryOperation<void, void>(
    { operation: "change_password", keys: [`account:${params.id}`], calls: 1 },
    {
      remote: async (directory) => {
        const response = await directory.call({
          url: config.data.url,
          ipaSession,
          method: "user_mod",
          args: [uid],
          options: {
            userpassword: newPassword,
          },
        });
        if (response.error) {
          return {
            ok: false,
            error: response.error.message ?? "Failed to change password.",
            status: freeipa.util.mapIpaErrorCode(response.error.code),
          };
        }
        return { ok: true, data: undefined };
      },
      commit: async () => ({ ok: true, data: undefined }),
    },
  );
};
