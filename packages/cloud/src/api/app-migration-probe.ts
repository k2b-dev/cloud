import { type Context, Hono } from "hono";
import { z } from "zod";
import { recordAppMigrationProbe } from "../services/app-migration-evidence";
import { authenticateSignedAppRequest } from "./authenticate-app-request";

export { APP_MIGRATION_RECEIPT_PATH } from "../contracts/app-migration";

/** The body is one nonce. The proof covers its digest, so it is read before the signature is checked: keep that small. */
const MAX_PROBE_BODY_BYTES = 256;
type ProbeScope = Parameters<typeof authenticateSignedAppRequest>[1];

/**
 * Core-only, without a Cloud session: a signed, single-use app proof is the credential, with the same authentication,
 * replay and explicit grant checks as broker/OAuth requests. The answer carries a status and an error code, never data.
 */
export const createAppMigrationProbeRoutes = (
  authenticate = (c: Context, scope: ProbeScope) => authenticateSignedAppRequest(c, scope, { maxBodyBytes: MAX_PROBE_BODY_BYTES }),
  record = recordAppMigrationProbe,
) =>
  new Hono().post("/:scope", async (c) => {
    const scope = z.enum(["identity:invoke", "oauth:issue"]).safeParse(c.req.param("scope"));
    if (!scope.success) return c.body(null, 404);
    const identity = await authenticate(c, scope.data);
    if (identity instanceof Response) return identity;
    if (!identity.keyId) return c.body(null, 401);
    const body = z
      .object({ nonce: z.uuid() })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.body(null, 400);
    await record({ keyId: identity.keyId, scope: scope.data, nonce: body.data.nonce });
    return c.body(null, 204);
  });
