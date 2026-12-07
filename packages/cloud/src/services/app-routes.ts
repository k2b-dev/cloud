import { readAppRegistrySnapshot } from "../_internal/registry";
import { appRouteOwner } from "../contracts/app-routes";

/** Which application receives a path, decided as the gateway decides it, from the live app registry. */
export const appRoutes = {
  /** The application the gateway routes `pathname` to now; `null` when none does or when that is not certain. */
  ownerOf: async (pathname: string): Promise<string | null> => appRouteOwner((await readAppRegistrySnapshot()).apps, pathname),
};
