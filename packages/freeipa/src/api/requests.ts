import { createHash } from "node:crypto";
import {
  type AuthContext,
  auth,
  clientIp,
  clientIpBucket,
  getLocale,
  jsonResponse,
  REQUEST_IDLE_TIMEOUT_MAX_SECONDS,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  rateLimit,
  ratelimit,
  setRequestTimeout,
  v,
} from "@k2b/cloud/server";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import {
  approve,
  confirmEmail,
  deny,
  listRequests,
  type RequestError,
  type RequestFailure,
  requestForAccount,
  requestOf,
  requestWithoutAccount,
  withdraw,
} from "../backend/requests";
import { requestDeps } from "../backend/requests/deps";

const name = z.string().trim().min(1).max(100);
const RequestBodySchema = z.object({
  givenName: name,
  familyName: name,
  displayName: z.string().trim().max(200).optional(),
  phone: z.string().trim().max(50).optional(),
  comment: z.string().trim().max(2000).optional(),
  /** The person accepts the terms of use and the privacy notice. */
  acceptedTerms: z.literal(true),
});
const PublicRequestSchema = RequestBodySchema.extend({ email: z.email().max(254) });
const ConfirmSchema = z.object({ token: z.string().min(20).max(200) });
const ListQuerySchema = z.object({ after: z.uuid().optional() });
const IdParamSchema = z.object({ id: z.uuid() });
const ApproveSchema = z.object({ handle: z.string().trim().min(1).max(64).optional() });
const DenySchema = z.object({ reason: z.string().trim().max(2000).optional() });

const AccountRequestSchema = z.object({
  id: z.uuid(),
  account: z.uuid().nullable(),
  handle: z.string().nullable(),
  email: z.string(),
  givenName: z.string(),
  familyName: z.string(),
  displayName: z.string().nullable(),
  phone: z.string().nullable(),
  comment: z.string().nullable(),
  status: z.enum(["unconfirmed", "pending", "approving", "open", "completed", "denied", "withdrawn"]),
  failure: z.string().nullable(),
  failureSource: z.string().nullable().describe("Core's code when `failure` is `refused`, such as `local_linux_identity`"),
  createdAt: z.string(),
});
const RequestErrorSchema = z.object({ code: z.string(), suggestion: z.string().optional(), source: z.string().optional() });

// Budgets per client and per email: a person sends a request a few times at most; more is a script.
const perClient = ratelimit({ id: "freeipa-request", prefix: "freeipa:rate-limit", limit: 5, windowSecs: 3_600 });
const perEmail = ratelimit({ id: "freeipa-request-email", prefix: "freeipa:rate-limit", limit: 3, windowSecs: 86_400 });
const confirmPerClient = ratelimit({ id: "freeipa-request-confirm", prefix: "freeipa:rate-limit", limit: 20, windowSecs: 3_600 });

const statusOf: Record<RequestFailure, 400 | 401 | 404 | 409 | 503> = {
  disabled: 404,
  not_found: 404,
  already_requested: 409,
  not_pending: 409,
  reauthenticate: 401,
  handle_required: 400,
  handle_taken: 409,
  email_taken: 409,
  entry_exists: 409,
  entry_changed: 409,
  directory_unavailable: 503,
  settling: 409,
  mail_failed: 503,
  refused: 409,
  unavailable: 503,
};
const refused = (c: Context<AuthContext>, error: RequestError) => c.json(error, statusOf[error.code]);
const tooMany = (c: Context<AuthContext>) => c.json({ code: "rate_limited" }, 429);

/** The signed-in person behind a browser session, or null for anonymous visitors and other credentials. */
const personOf = (c: Context<AuthContext>) => {
  const actor = c.get("actor");
  return actor?.kind === "user" ? actor.user : null;
};

const adminOf = (c: Context<AuthContext>) => {
  const actor = c.get("actor");
  return actor.kind === "user" ? actor.user : actor.delegatedUser;
};

const errors = {
  400: jsonResponse(RequestErrorSchema, "Invalid request"),
  401: jsonResponse(RequestErrorSchema, "Sign in again"),
  404: jsonResponse(RequestErrorSchema, "Requests are closed, or no such request"),
  409: jsonResponse(RequestErrorSchema, "The request cannot change this way"),
  429: jsonResponse(RequestErrorSchema, "Too many requests"),
  503: jsonResponse(RequestErrorSchema, "FreeIPA or Core is unavailable"),
};

// Mounted at `/api/freeipa/requests`, before the administrator guard: each route checks who may use it.
const requests = new Hono<AuthContext>()
  .post(
    "/public",
    describeRoute({
      tags: ["Account requests"],
      summary: "Request an account without a Cloud account",
      description:
        "Always answers 202: an email that already has an account gets a mail asking to sign in and request there, any other gets a confirmation link.",
      responses: { 202: jsonResponse(z.object({ accepted: z.literal(true) }), "Accepted"), ...errors },
    }),
    auth.requireRole("*"),
    v("json", PublicRequestSchema),
    async (c) => {
      if ((await perClient.check(clientIpBucket(clientIp(c)))).limited) return tooMany(c);
      const { acceptedTerms: _, ...input } = c.req.valid("json");
      const email = input.email.trim().toLowerCase();
      // The answer is the same over the email's budget: a limit never tells anything about the address.
      if ((await perEmail.check(createHash("sha256").update(email).digest("hex"))).limited) return c.json({ accepted: true as const }, 202);
      const result = await requestWithoutAccount(requestDeps, { ...input, email }, getLocale(c));
      return result.ok ? c.json(result.data, 202) : refused(c, result.error);
    },
  )
  .post(
    "/confirm",
    describeRoute({
      tags: ["Account requests"],
      summary: "Confirm the email of a request",
      responses: { 200: jsonResponse(z.object({ confirmed: z.boolean() }), "Whether the link confirmed a request"), ...errors },
    }),
    auth.requireRole("*"),
    v("json", ConfirmSchema),
    async (c) => {
      if ((await confirmPerClient.check(clientIpBucket(clientIp(c)))).limited) return tooMany(c);
      const result = await confirmEmail(requestDeps, c.req.valid("json").token);
      return result.ok ? c.json(result.data) : refused(c, result.error);
    },
  )
  .use("/mine", rateLimit())
  .get(
    "/mine",
    describeRoute({
      tags: ["Account requests"],
      summary: "The signed-in person's open request",
      responses: { 200: jsonResponse(z.object({ request: AccountRequestSchema.nullable() }), "The open request or null"), ...errors },
    }),
    auth.requireRole("authenticated"),
    async (c) => {
      const person = personOf(c);
      if (!person) return refused(c, { code: "reauthenticate" });
      return c.json({ request: await requestOf(person.id) });
    },
  )
  .post(
    "/mine",
    describeRoute({
      tags: ["Account requests"],
      summary: "Request a FreeIPA account for the signed-in Cloud account",
      description: "Needs a browser sign-in from the last ten minutes, else answers 401 `reauthenticate`.",
      responses: { 201: jsonResponse(z.object({ request: z.uuid() }), "Requested"), ...errors },
    }),
    auth.requireRole("authenticated"),
    v("json", RequestBodySchema),
    async (c) => {
      const person = personOf(c);
      if (!person) return refused(c, { code: "reauthenticate" });
      if (person.provider !== "local") return refused(c, { code: "refused", source: "account_conflict" });
      const { acceptedTerms: _, ...input } = c.req.valid("json");
      const signIn = await auth.browserSignIn(c);
      const result = await requestForAccount(
        requestDeps,
        { id: person.id, handle: person.uid, email: person.mail, signIn: signIn && { userId: signIn.userId, sid: signIn.sid } },
        input,
      );
      return result.ok ? c.json(result.data, 201) : refused(c, result.error);
    },
  )
  .delete(
    "/mine",
    describeRoute({
      tags: ["Account requests"],
      summary: "Withdraw the signed-in person's request",
      responses: { 200: jsonResponse(z.object({ withdrawn: z.boolean() }), "Whether a waiting request was withdrawn"), ...errors },
    }),
    auth.requireRole("authenticated"),
    async (c) => {
      const person = personOf(c);
      if (!person) return refused(c, { code: "reauthenticate" });
      return c.json(await withdraw(requestDeps, person.id));
    },
  )
  .use("/", rateLimit(), auth.requireRole("admin"))
  .use("/:id/*", rateLimit(), auth.requireRole("admin"))
  .get(
    "/",
    describeRoute({
      tags: ["Account requests"],
      summary: "Requests that wait for an administrator",
      responses: {
        200: jsonResponse(z.object({ requests: z.array(AccountRequestSchema), next: z.uuid().nullable() }), "Oldest first"),
        ...errors,
      },
    }),
    v("query", ListQuerySchema),
    async (c) => c.json(await listRequests(c.req.valid("query").after)),
  )
  .post(
    "/:id/approve",
    describeRoute({
      tags: ["Account requests"],
      summary: "Approve a request",
      description:
        "Creates the FreeIPA user and the account. A request without an account needs `handle`; `handle_taken` carries a free suggestion.",
      responses: { 200: jsonResponse(z.object({ handle: z.string() }), "Approved"), ...errors },
    }),
    v("param", IdParamSchema),
    v("json", ApproveSchema),
    async (c) => {
      const admin = adminOf(c);
      if (!admin) return c.json({ code: "forbidden" }, 403);
      // Several FreeIPA and Core steps in a row, which end at the approval's deadline.
      setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_MAX_SECONDS);
      const result = await approve(requestDeps, c.req.valid("param").id, c.req.valid("json"), admin.id, getLocale(c)).finally(() =>
        setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS),
      );
      return result.ok ? c.json(result.data) : refused(c, result.error);
    },
  )
  .post(
    "/:id/deny",
    describeRoute({
      tags: ["Account requests"],
      summary: "Decline a request",
      description: "With a reason, the person gets it by email.",
      responses: { 200: jsonResponse(z.object({ denied: z.literal(true) }), "Declined"), ...errors },
    }),
    v("param", IdParamSchema),
    v("json", DenySchema),
    async (c) => {
      const admin = adminOf(c);
      if (!admin) return c.json({ code: "forbidden" }, 403);
      const result = await deny(requestDeps, c.req.valid("param").id, c.req.valid("json").reason, admin.id, getLocale(c));
      return result.ok ? c.json(result.data) : refused(c, result.error);
    },
  );

export default requests;
