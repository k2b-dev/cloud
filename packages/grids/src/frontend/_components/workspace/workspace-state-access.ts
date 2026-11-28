import type { PermissionLevel } from "@k2b/cloud/server";
import { gridsService } from "../../../service";
import type { AuthUser } from "./workspace-state-model";

const resolveLevel = async (user: AuthUser, baseId: string) => {
  const grants = await gridsService.permission.loadBaseGrantsForSubject({ baseId, subject: { type: "user", userId: user.id } });
  return gridsService.permission.resolve(grants, { baseId });
};

/** The base levels of a page load, by base: only for the user object that `userForOneLoad` made for that load. */
const levelsOfLoad = new WeakMap<AuthUser, Map<string, Promise<PermissionLevel>>>();

/**
 * The person of one page load: the parts of the load (catalog, records, documents, workflows) ask for the same base
 * level several times, and with this user they read the base's grants once. The memory belongs to this object only,
 * which no other request holds, and ends with the load (`endOneLoad`): a grant changed meanwhile counts for everything
 * after it. A transaction that authorizes a change reads its grants with its own `db` and never through this memory.
 */
export const userForOneLoad = (user: AuthUser): AuthUser => {
  const own = { ...user };
  levelsOfLoad.set(own, new Map());
  return own;
};

/**
 * Ends the load's memory: from here on the same user object reads the grants afresh, so work the load started that
 * still runs after it (a promise, a stream, a refresh) sees a grant revoked meanwhile.
 */
export const endOneLoad = (user: AuthUser) => {
  levelsOfLoad.delete(user);
};

export const resolveBaseLevel = (user: AuthUser, baseId: string): Promise<PermissionLevel> => {
  const levels = levelsOfLoad.get(user);
  if (!levels) return resolveLevel(user, baseId);
  const known = levels.get(baseId);
  if (known) return known;
  const level = resolveLevel(user, baseId);
  levels.set(baseId, level);
  return level;
};

export const canReadBase = async (user: AuthUser, baseId: string): Promise<boolean> =>
  gridsService.permission.hasAtLeast(await resolveBaseLevel(user, baseId), "read");
