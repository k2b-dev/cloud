import { Hono } from "hono";
import { createObjectServiceAccountRoutes, objectServiceAccountsPath } from "../../packages/cloud/src/api/object-service-accounts";
import type { AppMeta } from "../../packages/cloud/src/contracts/app";
import type { CapabilityDefinitions } from "../../packages/cloud/src/contracts/capabilities";
import type { AuthContext } from "../../packages/cloud/src/server";

/** The routes for service accounts that Cloud adds to an application whose types declare them, at their real address. */
export const objectServiceAccountsHttp = (app: Pick<AppMeta, "id" | "routes">, definitions: CapabilityDefinitions) => {
  const accounts = createObjectServiceAccountRoutes(app.id, definitions);
  if (!accounts) throw new Error(`${app.id} declares no service accounts`);
  return new Hono<AuthContext>().route(objectServiceAccountsPath(app), accounts);
};
