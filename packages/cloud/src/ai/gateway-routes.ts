import type { Result, ServiceError } from "@k2b/stdlib";
import { type Context, Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { AccessEntrySchema } from "../contracts/shared";
import { AccessMutationBusyError, type AuthContext, fail, getLocale, jsonResponse, ok, respond, v } from "../server";
import { type AiGatewayEntry, aiGateway } from "./gateway";
import { aiGatewayMessages } from "./gateway-messages";

const GatewayAccessSchema = z.object({
  principal: z.object({ type: z.literal("service_account"), serviceAccountId: z.uuid() }),
  permission: z.literal("read").describe("The only level: the account may use your AI models."),
});
const GatewayEntrySchema = AccessEntrySchema.extend({
  lastUsedAt: z.iso
    .datetime()
    .nullable()
    .optional()
    .describe(
      "When the current key of the account was last used, here or anywhere else. Null for never. Missing for a request with the key of a service account.",
    ),
});
const EntrySchema = z.object({ access: GatewayEntrySchema });

const caller = <E extends AuthContext>(c: Context<E>) => ({ actor: c.get("actor"), accessSubject: c.get("accessSubject") });
const refusal = "The caller is not a person, or a program that may do everything the person may do";

/** Waits for `answer` and says a refusal of the gateway in the language of the request. Code and status stay. */
const inLocale = async <T>(c: Context<AuthContext>, answer: Promise<Result<T>>): Promise<Result<T>> => {
  const messages: Record<string, string | undefined> = aiGatewayMessages(getLocale(c));
  const refused = (error: ServiceError) => fail({ ...error, message: messages[error.code] ?? error.message });
  try {
    const result = await answer;
    return result.ok ? result : refused(result.error);
  } catch (error) {
    if (!(error instanceof AccessMutationBusyError)) throw error;
    const { code, message, retryable } = error;
    const busy = { code, message, retryable, status: 409 as const };
    return refused(busy);
  }
};

/** The list as `GET /access` answers it, for the first picture of a page. Null when this request may not read it. */
export const loadAiGatewayAccess = async <E extends AuthContext>(c: Context<E>): Promise<AiGatewayEntry[] | null> => {
  const access = await aiGateway.list(caller(c), getLocale(c));
  return access.ok ? access.data : null;
};

/** Who may use the AI models of the person who asks, through the OpenAI-compatible API. Behind the sign-in of `/api/ai`. */
export const aiGatewayRoutes = new Hono<AuthContext>()
  .get(
    "/access",
    describeRoute({
      tags: ["AI"],
      summary: "List the service accounts that you let use your AI models",
      description: "An entry with `atRest: true` does not count at the moment: the account cannot use your models until it does again.",
      responses: {
        200: jsonResponse(z.object({ access: z.array(GatewayEntrySchema) }), "Your service accounts"),
        403: { description: refusal },
      },
    }),
    async (c) => {
      const access = await inLocale(c, aiGateway.list(caller(c), getLocale(c)));
      return access.ok ? respond(c, ok({ access: access.data })) : respond(c, access);
    },
  )
  .post(
    "/access",
    describeRoute({
      tags: ["AI"],
      summary: "Let one of your service accounts use your AI models",
      description:
        "For an account of yours that reaches only what you add it to. An account that has an entry already keeps it, and an entry with `atRest: true` counts again.",
      responses: {
        200: jsonResponse(EntrySchema, "The account had an entry already, and has access"),
        201: jsonResponse(EntrySchema, "The account may use your AI models"),
        403: { description: `${refusal}, or the account cannot be added` },
        409: { description: "Access is being changed at the same moment. Try again" },
      },
    }),
    v("json", GatewayAccessSchema),
    async (c) => {
      const added = await inLocale(c, aiGateway.add(caller(c), c.req.valid("json").principal.serviceAccountId, getLocale(c)));
      return added.ok ? respond(c, ok({ access: added.data.entry }), added.data.added ? 201 : 200) : respond(c, added);
    },
  )
  .delete(
    "/access/:accessId",
    describeRoute({
      tags: ["AI"],
      summary: "Stop a service account from using your AI models",
      responses: {
        200: jsonResponse(z.object({ deleted: z.literal(true) }), "The next request of the account fails"),
        403: { description: refusal },
        404: { description: "You have no such entry" },
        409: { description: "Access is being changed at the same moment. Try again" },
      },
    }),
    v("param", z.object({ accessId: z.uuid() })),
    async (c) => {
      const removed = await inLocale(c, aiGateway.remove(caller(c), c.req.valid("param").accessId));
      return removed.ok ? respond(c, ok({ deleted: true as const })) : respond(c, removed);
    },
  );
