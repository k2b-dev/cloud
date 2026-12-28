import { type AuthContext, auth, jsonResponse, rateLimit, requiresAdmin, respond, respondMessage, v } from "@k2b/cloud/server";
import { err, fail, ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import {
  CLIENTS_PER_PAGE,
  CreateProxyAuthClientSchema,
  ErrorResponseSchema,
  MessageResponseSchema,
  ProxyAuthClientListQuerySchema,
  ProxyAuthClientParamSchema,
  ProxyAuthClientSchema,
  UpdateProxyAuthClientSchema,
} from "@/contracts";
import { proxyAuthService } from "../service";

const ProxyAuthClientListSchema = z.array(ProxyAuthClientSchema);

/** A client change is recorded with the person behind it, so an account with rights of its own cannot make one. */
const withoutPerson = () => fail(err.forbidden("Proxy auth client management requires a user-backed actor"));

const app = new Hono<AuthContext>()
  .use(rateLimit())
  .use(auth.requireRole("admin"))

  .get(
    "/",
    describeRoute({
      tags: ["Proxy Auth"],
      summary: "List proxy auth clients",
      description: "Supply a page number to read 50 clients at a time, blocked clients first. Omit page for the full list by name.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(ProxyAuthClientListSchema, "List of proxy auth clients"),
        400: jsonResponse(ErrorResponseSchema, "Invalid client list query"),
      },
    }),
    v("query", ProxyAuthClientListQuerySchema),
    async (c) => {
      const { page, search } = c.req.valid("query");
      const clientsPage = await proxyAuthService.client.list({
        pagination: page ? { page, perPage: CLIENTS_PER_PAGE } : undefined,
        filter: { query: search },
      });
      return respond(c, ok(clientsPage.items));
    },
  )

  .get(
    "/:id",
    describeRoute({
      tags: ["Proxy Auth"],
      summary: "Get proxy auth client",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(ProxyAuthClientSchema, "Proxy auth client details"),
        400: jsonResponse(ErrorResponseSchema, "Invalid client id"),
        404: jsonResponse(ErrorResponseSchema, "Client not found"),
      },
    }),
    v("param", ProxyAuthClientParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const client = await proxyAuthService.client.get({ id });
      if (!client) return respond(c, fail(err.notFound("Client")));
      return respond(c, ok(client));
    },
  )

  .post(
    "/",
    describeRoute({
      tags: ["Proxy Auth"],
      summary: "Create proxy auth client",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(ProxyAuthClientSchema, "Created proxy auth client"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
      },
    }),
    v("json", CreateProxyAuthClientSchema),
    async (c) => {
      const data = c.req.valid("json");
      const { person } = auth.getCaller(c);
      if (!person) return respond(c, withoutPerson());
      return respond(c, proxyAuthService.client.create({ data, createdBy: person.id }));
    },
  )

  .put(
    "/:id",
    describeRoute({
      tags: ["Proxy Auth"],
      summary: "Update proxy auth client",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Client updated"),
        400: jsonResponse(ErrorResponseSchema, "Invalid request"),
        404: jsonResponse(ErrorResponseSchema, "Client not found"),
      },
    }),
    v("param", ProxyAuthClientParamSchema),
    v("json", UpdateProxyAuthClientSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const { person } = auth.getCaller(c);
      if (!person) return respond(c, withoutPerson());
      return respondMessage(c, proxyAuthService.client.update({ id, data: c.req.valid("json"), actorId: person.id }), "Client updated");
    },
  )

  .delete(
    "/:id",
    describeRoute({
      tags: ["Proxy Auth"],
      summary: "Delete proxy auth client",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "Client deleted"),
        400: jsonResponse(ErrorResponseSchema, "Invalid client id"),
        404: jsonResponse(ErrorResponseSchema, "Client not found"),
      },
    }),
    v("param", ProxyAuthClientParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const { person } = auth.getCaller(c);
      if (!person) return respond(c, withoutPerson());
      return respondMessage(c, proxyAuthService.client.remove({ id, actorId: person.id }), "Client deleted");
    },
  );

export default app;
export type ApiType = typeof app;
