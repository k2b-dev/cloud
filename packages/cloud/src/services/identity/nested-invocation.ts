import type { SQL } from "bun";
import { decodeProtectedHeader } from "jose";
import { z } from "zod";
import { type CapabilityOrigin, CapabilityOriginSchema } from "../../contracts/capabilities";
import type { RequestActor, RequestCredentialProof } from "../../server/middleware/auth";
import { isAccountExpired } from "../account-model";
import { resolveOAuthTokenActor } from "../oauth-tokens";
import { requireReadCommitted } from "../postgres";
import { requestCacheRedis } from "../request-cache-redis";
import { getOverview, isApiTokenCurrent } from "../service-account-credentials";
import { loadJwtSessionIdentity } from "../session/user";
import { CLOUD_INVOCATION_TOKEN_TTL_SECONDS, IDENTITY_MAX_COMPACT_TOKEN_BYTES } from "./constants";
import type { CloudInvocationClaims } from "./invocation-token";

// The first consumer performs one resource-reader check. Budget exactly that
// dependency: one Query, one hop, no recursive fan-out or automatic retries.
// Optional lease setup may spend at most 1% of the parent's 30-second token
// lifetime (300 ms), taken from the original operation's remaining budget.
export const NESTED_INVOCATION_SETUP_BUDGET_MS = (CLOUD_INVOCATION_TOKEN_TTL_SECONDS * 1000) / 100;

const ProofSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("session"),
      userId: z.uuid(),
      sid: z.uuid(),
      authEpoch: z.number().int().nonnegative(),
      expiresAt: z.iso.datetime(),
    })
    .strict(),
  z.object({ kind: z.literal("oauth"), payload: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ kind: z.literal("api_key"), credentialId: z.uuid() }).strict(),
]);
/** Only an Assistant or choice call carries turn authority, and such a call always names its turn. */
export const nestedLeaseTurnMatches = (origin: CapabilityOrigin, hasTurn: boolean): boolean =>
  (origin === "assistant" || origin === "choice") === hasTurn;

const LeaseSchema = z
  .object({
    appId: z.string(),
    deadline: z.number().int().positive(),
    origin: CapabilityOriginSchema,
    proof: ProofSchema.optional(),
    assistantTurn: z.object({ conversationId: z.uuid(), turnId: z.uuid() }).strict().optional(),
  })
  .strict()
  .refine((lease) => nestedLeaseTurnMatches(lease.origin, !!lease.assistantTurn), {
    message: "Turn authority requires the Assistant or choice origin",
  });
export type NestedInvocationLease = z.infer<typeof LeaseSchema>;

const key = (id: string) => `identity:nested:v1:${id}`;
const TAKE = `local value = redis.call('GET', KEYS[1])
if not value or redis.call('EXISTS', KEYS[2]) == 1 then return nil end
redis.call('SET', KEYS[2], '1', 'PX', ARGV[1])
return value`;

export const nestedInvocationLeases = {
  async create(claims: CloudInvocationClaims, lease: NestedInvocationLease, signal?: AbortSignal): Promise<void> {
    const value = LeaseSchema.parse(lease);
    const ttl = Math.min(claims.exp * 1000, value.deadline) - Date.now();
    if (ttl <= 0) throw new Error("Invocation expired");
    const json = JSON.stringify(value);
    if (Buffer.byteLength(json) > IDENTITY_MAX_COMPACT_TOKEN_BYTES)
      throw new Error("Invocation lease exceeds the identity metadata budget");
    const client = await requestCacheRedis();
    signal?.throwIfAborted();
    await client.send("SET", [key(claims.jti), json, "PX", String(ttl), "NX"]);
    // A command already sent cannot be cancelled. Remove its late result when
    // the bounded setup has released the original dispatch in the meantime.
    if (signal?.aborted) {
      await client.send("DEL", [key(claims.jti)]);
      signal.throwIfAborted();
    }
  },
  async read(id: string): Promise<NestedInvocationLease | null> {
    const value = await (await requestCacheRedis()).send("GET", [key(id)]);
    if (typeof value !== "string" || Buffer.byteLength(value) > IDENTITY_MAX_COMPACT_TOKEN_BYTES) return null;
    const parsed = LeaseSchema.safeParse(JSON.parse(value));
    return parsed.success && parsed.data.deadline > Date.now() ? parsed.data : null;
  },
  async take(id: string): Promise<NestedInvocationLease | null> {
    const value = await (await requestCacheRedis()).send("EVAL", [
      TAKE,
      "2",
      key(id),
      `${key(id)}:used`,
      String(CLOUD_INVOCATION_TOKEN_TTL_SECONDS * 1000),
    ]);
    if (typeof value !== "string" || Buffer.byteLength(value) > IDENTITY_MAX_COMPACT_TOKEN_BYTES) return null;
    const parsed = LeaseSchema.safeParse(JSON.parse(value));
    return parsed.success && parsed.data.deadline > Date.now() ? parsed.data : null;
  },
  async revoke(id: string): Promise<void> {
    await (await requestCacheRedis()).send("DEL", [key(id)]);
  },
};

/** Recheck the source's revocation coordinates; no reusable credential is stored. */
export const isNestedSourceCurrent = async (
  proof: RequestCredentialProof,
  parent: Pick<CloudInvocationClaims, "sub" | "credential_kind" | "credential_id" | "principal_type" | "scopes">,
): Promise<boolean> => {
  if (proof.kind !== parent.credential_kind) return false;
  if (proof.kind === "session") {
    return (
      proof.userId === parent.sub &&
      Date.parse(proof.expiresAt) > Date.now() &&
      !!(await loadJwtSessionIdentity({ userId: proof.userId, sid: proof.sid, authEpoch: proof.authEpoch }))
    );
  }
  if (proof.kind === "api_key") {
    if (proof.credentialId !== parent.credential_id) return false;
    const credential = await getOverview({ id: proof.credentialId });
    return (
      !!credential &&
      credential.status === "active" &&
      credential.serviceAccountId === parent.sub &&
      (!credential.expiresAt || Date.parse(credential.expiresAt) > Date.now()) &&
      parent.scopes.length === credential.scopes.length &&
      parent.scopes.every((scope) => credential.scopes.includes(scope))
    );
  }
  if (typeof proof.payload.exp !== "number" || proof.payload.exp * 1000 <= Date.now()) return false;
  const current = await resolveOAuthTokenActor(proof.payload);
  return (
    !!current &&
    current.kind === parent.principal_type &&
    (current.kind === "user" ? current.user.id : current.serviceAccount.id) === parent.sub &&
    parent.scopes.every((scope) => current.scopes.includes(scope))
  );
};

/**
 * Whether the credential that admitted a request still works, read on the connection of a READ COMMITTED transaction. It
 * answers like a new sign-in with the same credential, whose signature or secret was verified before. A bearer token
 * names the key it was signed with, which can be revoked since.
 */
export const isAdmittedSourceCurrent = async (
  { proof, actor, bearer }: { proof: RequestCredentialProof; actor: RequestActor; bearer: string | null },
  db: SQL,
): Promise<boolean> => {
  if (proof.kind === "api_key")
    return actor.kind === "service_account" && actor.credentialId === proof.credentialId && isApiTokenCurrent(proof.credentialId, db);
  const kid = proof.kind === "oauth" && bearer ? decodeProtectedHeader(bearer).kid : undefined;
  const [state] = await db<{ isolation: string; signed: boolean }[]>`
    SELECT current_setting('transaction_isolation') AS isolation, EXISTS (
      SELECT 1 FROM auth.signing_keys
      WHERE kid = ${kid ?? null} AND purpose = 'oauth' AND state <> 'revoked' AND verify_until > statement_timestamp()) AS signed`;
  requireReadCommitted(state?.isolation);
  if (nestedSourceDeadline(proof) <= Date.now()) return false;
  if (proof.kind === "session") {
    const identity = actor.kind === "user" && actor.user.id === proof.userId ? await loadJwtSessionIdentity(proof, db) : null;
    return identity !== null && !isAccountExpired(identity.accountExpires);
  }
  const current = state?.signed ? await resolveOAuthTokenActor(proof.payload, db) : null;
  if (current?.kind === "user") return actor.kind === "user" && current.user.id === actor.user.id;
  return current !== null && actor.kind === "service_account" && current.serviceAccount.id === actor.serviceAccount.id;
};

export const nestedSourceDeadline = (proof: RequestCredentialProof | undefined): number => {
  if (proof?.kind === "session") return Date.parse(proof.expiresAt);
  if (proof?.kind === "oauth") return typeof proof.payload.exp === "number" ? proof.payload.exp * 1000 : 0;
  return Infinity;
};
