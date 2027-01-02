import type { sql } from "@k2b/cloud";
import {
  type AuthContext,
  actorCredentialScopeCeiling,
  auth,
  authorizedId,
  createPermissionContext,
  defineFactLoader,
  defineRule,
  hasPermission,
  type PermissionContext,
  type PermissionLevel,
  type RequestActor,
  type RequestAuthority,
} from "@k2b/cloud/server";
import type { Context } from "hono";
import { loadSpaceGrants } from "./service/space-grants";

export const SPACES_APP_ID = "spaces";
export const SPACE_RESOURCE_TYPE = "space";
/** The Space as the rest of Cloud names it: by its public ID, as its capabilities do. */
export const spaceObject = (shortId: string) => ({ type: `${SPACES_APP_ID}.${SPACE_RESOURCE_TYPE}`, id: shortId });
/**
 * Every name under which accounts belong to a Space. The accounts of its API keys still carry the internal ID, so who
 * asks for the accounts of a Space asks for both. The public ID comes first.
 */
export const spaceObjects = (space: { id: string; shortId: string }) => [spaceObject(space.shortId), spaceObject(space.id)] as const;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const isSpaceResourceId = (value: string | null | undefined): value is string => Boolean(value && UUID_PATTERN.test(value));

export const spaceFacts = defineFactLoader({
  name: "spaces.space.facts",
  canonicalize: (id) => (isSpaceResourceId(id) ? id.toLowerCase() : null),
  load: async ({ accessSubject }, ids, db) => {
    // Only the entries of a Space decide who reaches it, for every sort of account.
    const levels = await loadSpaceGrants(accessSubject, ids, db);
    return new Map(ids.map((id, i) => [id, { space: levels[i * 2] ?? ("none" as const), member: levels[i * 2 + 1] ?? ("none" as const) }]));
  },
});
export const spaceRule = defineRule({ name: "spaces.space", loader: spaceFacts, decide: (facts) => facts.space });
export const spaceMember = defineRule({ name: "spaces.member", loader: spaceFacts, decide: (facts) => facts.member });

export type SpaceMinimum = Exclude<PermissionLevel, "none">;
export type SpaceRequest = { authority: RequestAuthority; permissions: PermissionContext };

declare module "hono" {
  interface ContextVariableMap {
    spacesRequest: SpaceRequest;
  }
}

/** What a request may do in Spaces: the lower of the entries and of what its sign-in allows for this app. */
export const spacePermissions = (authority: RequestAuthority, options: { db?: typeof sql; signal?: AbortSignal } = {}) =>
  createPermissionContext(authority, { ...options, app: SPACES_APP_ID });

/** The most that the sign-in of a request allows in Spaces. Every read across Spaces and every batch asks it. */
export const signInAllows = (request: RequestActor | RequestAuthority, level: PermissionLevel) =>
  hasPermission(actorCredentialScopeCeiling(request, SPACES_APP_ID), level);

/** The level of a listed Space, lowered to what the sign-in allows. A list first asks {@link signInAllows} for `read`. */
export const lowerBySignIn = (request: RequestActor | RequestAuthority, granted: SpaceMinimum): SpaceMinimum =>
  (["admin", "write"] as const).find((level) => hasPermission(granted, level) && signInAllows(request, level)) ?? "read";

export function spaceRequest<E extends AuthContext>(c: Context<E>): SpaceRequest {
  const request = c.get("spacesRequest");
  if (request) return request;
  const authority = auth.getAuthority(c);
  const permissions = spacePermissions(authority, { signal: c.req.raw.signal });
  c.set("spacesRequest", { authority, permissions });
  return { authority, permissions };
}

export async function openSpace<L extends SpaceMinimum>(permissions: PermissionContext, id: string, minimum: L) {
  const access = await permissions.require(spaceRule, id, minimum);
  if (!access.ok) return null;
  const spaceId = authorizedId(access.data, spaceRule, minimum);
  const permission = await permissions.level(spaceRule, spaceId);
  return permission === "none" ? null : { spaceId, permission, proof: access.data };
}
