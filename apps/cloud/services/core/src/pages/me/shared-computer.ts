import { type AuthContext, isAppSessionActor } from "@k2b/cloud/server";
import { sharedWorkstationIdleSeconds } from "@k2b/cloud/services/session/shared-workstation";

/**
 * After how long without input a shared computer signs out, as the administration set it; null where the person cannot
 * mark this browser as one: the phone of the mobile app never is a shared computer.
 */
export const sharedComputerSeconds = async (actor: AuthContext["Variables"]["actor"]): Promise<number | null> =>
  isAppSessionActor(actor) ? null : sharedWorkstationIdleSeconds();
