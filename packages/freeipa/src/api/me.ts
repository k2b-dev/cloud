import { sql } from "@k2b/cloud";
import { type AuthContext, auth, jsonResponse, rateLimit, v } from "@k2b/cloud/server";
import { requireConfirmedBrowserSignIn, session } from "@k2b/cloud/services";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import {
  addSshKey,
  changePassword,
  extendAccount,
  type MeResult,
  meDeps,
  ownAccount,
  type Person,
  removeSshKey,
  SSH_KEY_LIMITS,
  updateContact,
} from "../backend/me";

const text = (max: number) => z.string().trim().max(max);
const ContactSchema = z.object({
  phone: text(50),
  address: z.object({ street: text(200), postalCode: text(20), city: text(100), state: text(100) }),
});
const KeySchema = z.object({ key: z.string().trim().min(1).max(SSH_KEY_LIMITS.length) });
const PasswordSchema = z.object({ currentPassword: z.string().min(1).max(1024), newPassword: z.string().min(8).max(1024) });

const OwnAccountSchema = z.object({
  handle: z.string(),
  email: z.string().nullable(),
  displayName: z.string(),
  phone: z.string(),
  mobile: z.string(),
  employeeType: z.string(),
  address: z.object({ street: z.string(), postalCode: z.string(), city: z.string(), state: z.string() }),
  sshKeys: z.array(z.object({ key: z.string(), fingerprint: z.string().nullable() })),
  linux: z.object({
    uidNumber: z.number().nullable(),
    gidNumber: z.number().nullable(),
    home: z.string().nullable(),
    shell: z.string().nullable(),
  }),
  expiresAt: z.string().nullable(),
  passwordExpiresAt: z.string().nullable(),
  extend: z.enum(["allowed", "never_expires", "off"]),
});
const ErrorSchema = z.object({ code: z.string() });
const errors = {
  400: jsonResponse(ErrorSchema, "The value or password was not accepted"),
  401: jsonResponse(ErrorSchema, "Sign in first"),
  403: jsonResponse(ErrorSchema, "Confirm it is you with a recent browser sign-in (`reauthenticate`), or not with this credential"),
  404: jsonResponse(ErrorSchema, "No FreeIPA account of this application belongs to the signed-in account"),
  409: jsonResponse(ErrorSchema, "The account cannot change this way, or another change of it runs (`busy`)"),
  503: jsonResponse(ErrorSchema, "FreeIPA or Core is unavailable"),
};

/** The person signed in to this request in their own name; API keys, delegated and service credentials are none. */
const personOf = (c: Context<AuthContext>): Person | null => {
  const actor = c.get("actor");
  if (actor?.kind !== "user") return null;
  return { id: actor.user.id, uid: actor.user.uid, provider: actor.user.provider, roles: actor.user.roles };
};

const answer = <T>(c: Context<AuthContext>, result: MeResult<T>, status: 200 = 200) =>
  result.ok ? c.json(result.data, status) : c.json({ code: result.error.code }, result.error.status as 400 | 404 | 409 | 503);

/**
 * SSH keys open the person's servers: a change needs this browser's own sign-in from the last ten minutes, as in
 * Core. The answer `reauthenticate` sends the person through the login.
 */
const recentBrowserSignIn = async (c: Context<AuthContext>): Promise<Response | null> => {
  if (auth.isAppSession(c)) return c.json({ code: "browser_required" }, 403);
  const signIn = await auth.browserSignIn(c);
  if (!signIn) return c.json({ code: "browser_required" }, 403);
  const stale = new Error("stale");
  try {
    await requireConfirmedBrowserSignIn(sql, signIn, () => {
      throw stale;
    });
  } catch (error) {
    if (error === stale) return c.json({ code: "reauthenticate" }, 403);
    throw error;
  }
  return null;
};

// /api/freeipa/me — the signed-in person's own FreeIPA account. Only for that account, and only while this application
// manages the FreeIPA accounts; every route checks the person itself, the application's entry rule stays for admins.
const app = new Hono<AuthContext>()
  .use("*", rateLimit(), auth.requireRole("authenticated"))
  .get(
    "/",
    describeRoute({
      tags: ["Own account"],
      summary: "The signed-in person's FreeIPA account",
      responses: { 200: jsonResponse(OwnAccountSchema, "The account as FreeIPA holds it"), ...errors },
    }),
    async (c) => {
      const person = personOf(c);
      if (!person) return c.json({ code: "not_freeipa" }, 404);
      return answer(c, await ownAccount(meDeps, person));
    },
  )
  .patch(
    "/contact",
    describeRoute({
      tags: ["Own account"],
      summary: "Change phone and address",
      description: "An empty value removes it.",
      responses: { 200: jsonResponse(OwnAccountSchema, "Changed"), ...errors },
    }),
    v("json", ContactSchema),
    async (c) => {
      const person = personOf(c);
      if (!person) return c.json({ code: "not_freeipa" }, 404);
      return answer(c, await updateContact(meDeps, person, c.req.valid("json")));
    },
  )
  .post(
    "/ssh-keys",
    describeRoute({
      tags: ["Own account"],
      summary: "Add an SSH public key",
      description: `At most ${SSH_KEY_LIMITS.keys} keys. Needs a browser sign-in from the last ten minutes.`,
      responses: { 200: jsonResponse(OwnAccountSchema, "Added"), ...errors },
    }),
    v("json", KeySchema),
    async (c) => {
      const person = personOf(c);
      if (!person) return c.json({ code: "not_freeipa" }, 404);
      const denied = await recentBrowserSignIn(c);
      if (denied) return denied;
      return answer(c, await addSshKey(meDeps, person, c.req.valid("json").key));
    },
  )
  .post(
    "/ssh-keys/remove",
    describeRoute({
      tags: ["Own account"],
      summary: "Remove an SSH public key",
      description:
        "Removes the key with this type and body; its comment does not matter. Needs a browser sign-in from the last ten minutes.",
      responses: { 200: jsonResponse(OwnAccountSchema, "Removed"), ...errors },
    }),
    v("json", KeySchema),
    async (c) => {
      const person = personOf(c);
      if (!person) return c.json({ code: "not_freeipa" }, 404);
      const denied = await recentBrowserSignIn(c);
      if (denied) return denied;
      return answer(c, await removeSshKey(meDeps, person, c.req.valid("json").key));
    },
  )
  .post(
    "/password",
    describeRoute({
      tags: ["Own account"],
      summary: "Change the password",
      description:
        "Needs the current password and Cloud on the web; FreeIPA's password policy applies. Every other sign-in ends; this browser stays signed in. `signInAgain` is true when it could not be kept.",
      responses: { 200: jsonResponse(z.object({ signInAgain: z.boolean() }), "Changed"), ...errors },
    }),
    // a new password outlives the phone, as in Core: only on the web
    auth.rejectAppSession,
    v("json", PasswordSchema),
    async (c) => {
      const person = personOf(c);
      if (!person) return c.json({ code: "not_freeipa" }, 404);
      const keep = await auth.browserSignIn(c);
      const changed = await changePassword(meDeps, person, c.req.valid("json"));
      if (!changed.ok) return answer(c, changed);
      const ended = await session
        .endOtherSignIns(person.id, { keep: keep && { sid: keep.sid, authEpoch: keep.authEpoch }, reason: "password_change" })
        .catch(() => null);
      // the password changed; sign-ins that could not be ended show as the next step, as in Core
      if (!ended) return c.json({ code: "sign_out_others_failed" }, 503);
      if (ended.kept) auth.session.setWebCookie(c, ended.kept.token, ended.kept.expiresAt);
      else if (keep) auth.session.clearWebCookie(c);
      return c.json({ signInAgain: !ended.kept });
    },
  )
  .post(
    "/extend",
    describeRoute({
      tags: ["Own account"],
      summary: "Extend the account",
      description: "Only when administrators allow it and the account expires; a later expiry stays.",
      responses: { 200: jsonResponse(OwnAccountSchema, "Extended"), ...errors },
    }),
    async (c) => {
      const person = personOf(c);
      if (!person) return c.json({ code: "not_freeipa" }, 404);
      return answer(c, await extendAccount(meDeps, person));
    },
  );

export default app;
