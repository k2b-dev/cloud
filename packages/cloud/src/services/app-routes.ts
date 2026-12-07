import { readAppRegistrySnapshot } from "../_internal/registry";
import { appRouteOwner } from "../contracts/app-routes";

/**
 * Which application receives a path, decided as the gateway decides it, in the observed registry snapshot.
 * @internal Platform routing for Core; applications have no contract on it.
 */
export const appRoutes = {
  /** The owner of `pathname` in the observed registry snapshot; `null` when none or when the snapshot leaves it open. */
  ownerOf: async (pathname: string): Promise<string | null> => appRouteOwner((await readAppRegistrySnapshot()).apps, pathname),
};
