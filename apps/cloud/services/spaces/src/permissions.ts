import {
  type AuthContext,
  auth,
  authorizedId,
  createPermissionContext,
  defineFactLoader,
  defineRule,
  type PermissionContext,
  type PermissionLevel,
  type RequestAuthority,
} from "@k2b/cloud/server";
import type { Context } from "hono";
import { loadSpaceGrants } from "./service/space-grants";

export const SPACES_APP_ID = "spaces";
export const SPACE_RESOURCE_TYPE = "space";
/** The space as Cloud names it for its service accounts. */
export const spaceObject = (spaceId: string) => ({ type: `${SPACES_APP_ID}.${SPACE_RESOURCE_TYPE}`, id: spaceId });
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const isSpaceResourceId = (value: string | null | undefined): value is string => Boolean(value && UUID_PATTERN.test(value));

export const spaceFacts = defineFactLoader({
  name: "spaces.space.facts",
  canonicalize: (id) => (isSpaceResourceId(id) ? id.toLowerCase() : null),
  load: async ({ actor, accessSubject }, ids, db) => {
    const account = actor.kind === "service_account" ? actor.serviceAccount : null;
    const open = ids.filter(
      (id) =>
        account?.kind !== "resource_bound" ||
        (account.appId === SPACES_APP_ID && account.resourceType === SPACE_RESOURCE_TYPE && account.resourceId === id),
    );
    const levels = await loadSpaceGrants(accessSubject, open, db);
    const positions = new Map(open.map((id, i) => [id, i * 2]));
    return new Map(
      ids.map((id) => {
        const index = positions.get(id);
        return [
          id,
          {
            space: index === undefined ? ("none" as const) : (levels[index] ?? "none"),
            member: index === undefined ? ("none" as const) : (levels[index + 1] ?? "none"),
          },
        ];
      }),
    );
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

export function spaceRequest<E extends AuthContext>(c: Context<E>): SpaceRequest {
  const request = c.get("spacesRequest");
  if (request) return request;
  const authority = auth.getAuthority(c);
  const permissions = createPermissionContext(authority, { signal: c.req.raw.signal });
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
