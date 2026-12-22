import { generateSpecs } from "hono-openapi";
import type { AppMeta } from "../contracts/app";
import { validationErrorResponse } from "../server/middleware/validator";

/** Both the live endpoint and the offline docs walk the bare router. Its paths are relative to the mount. */
export function openApiDocument(router: Parameters<typeof generateSpecs>[0], meta: Pick<AppMeta, "name" | "description">, path: string) {
  return generateSpecs(router, {
    defaultValidationErrorResponse: validationErrorResponse,
    documentation: {
      info: { title: meta.name, version: "0.0.1", description: meta.description },
      servers: [{ url: path.replace(/\/openapi\.json$/, "") || "/" }],
    },
  });
}
