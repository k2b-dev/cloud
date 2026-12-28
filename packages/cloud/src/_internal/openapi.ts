import type { Env, Hono } from "hono";
import { generateSpecs } from "hono-openapi";
import type { AppMeta } from "../contracts/app";
import type { AuthContext } from "../server/middleware/auth";
import { validationErrorResponse } from "../server/middleware/validator";

type Router = Parameters<typeof generateSpecs>[0];

/** Both the live endpoint and the offline docs walk the bare router. Its paths are relative to the mount. */
export async function openApiDocument(
  router: Router,
  meta: Pick<AppMeta, "name" | "description">,
  path: string,
  /** Routes that Cloud adds to the application, with the path where they are mounted. */
  added?: { router: Hono<AuthContext>; path: string },
) {
  const describe = <E extends Env>(routes: Hono<E>, url: string) =>
    generateSpecs(routes, {
      defaultValidationErrorResponse: validationErrorResponse,
      documentation: {
        info: { title: meta.name, version: "0.0.1", description: meta.description },
        servers: [{ url }],
      },
    });
  const own = await describe(router, path.replace(/\/openapi\.json$/, "") || "/");
  if (!added) return own;
  const more = await describe(added.router, added.path);
  const paths = Object.fromEntries(Object.entries(more.paths ?? {}).map(([key, item]) => [key, { ...item, servers: more.servers }]));
  return {
    ...own,
    paths: { ...own.paths, ...paths },
    components: { ...own.components, schemas: { ...more.components?.schemas, ...own.components?.schemas } },
  };
}
