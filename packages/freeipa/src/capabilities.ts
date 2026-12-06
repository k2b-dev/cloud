import {
  AccountSourceChangeExpiredDataSchema,
  AccountSourceChangeExpiredInputSchema,
  AccountSourceVerifyDataSchema,
  AccountSourceVerifyInputSchema,
  defineCapabilities,
} from "@k2b/cloud/contracts";
import { changeExpiredPassword, verifySignIn } from "./backend/accounts/sign-in";

/** People, Code and other applications never reach these Actions; Core calls them with app authority. */
const coreOnly = () => ({
  ok: false as const,
  error: { code: "FORBIDDEN", message: "Only Core calls this Action.", status: 403 as const },
});

/**
 * FreeIPA as an account source in Core. Core uses the sign-in checks only once the operator made this application the
 * owner of the source; until then Core's own FreeIPA sign-in stays in place.
 */
export const freeipaCapabilities = defineCapabilities({
  protocolVersion: 2,
  actions: {
    "signin.verify": {
      title: "Check a FreeIPA sign-in",
      description: "Checks a password, the account's directory entry, its lock, expiry and scope, and refreshes the account.",
      input: AccountSourceVerifyInputSchema,
      data: AccountSourceVerifyDataSchema,
      openWorld: false,
      destructive: false,
      idempotency: "none",
      run: coreOnly,
      app: {
        permission: "accounts:sign-in",
        callers: ["core"],
        run: async (input, context) => ({ ok: true, data: { data: await verifySignIn(input, context.signal) } }),
      },
    },
    "signin.change-expired": {
      title: "Replace an expired FreeIPA password",
      description: "Replaces an expired password of the account's directory entry under FreeIPA's password policy.",
      input: AccountSourceChangeExpiredInputSchema,
      data: AccountSourceChangeExpiredDataSchema,
      openWorld: false,
      destructive: false,
      idempotency: "none",
      run: coreOnly,
      app: {
        permission: "accounts:sign-in",
        callers: ["core"],
        run: async (input, context) => ({ ok: true, data: { data: await changeExpiredPassword(input, context.signal) } }),
      },
    },
  },
  accountSource: {
    title: "FreeIPA",
    signIn: { verify: "signin.verify", changeExpired: "signin.change-expired" },
  },
});
