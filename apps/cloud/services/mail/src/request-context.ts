import { type AuthContext, auth, getLocale } from "@k2b/cloud/server";
import type { Context } from "hono";
import { withOneAccessRead } from "./service/access";
import type { MailRequestContext, WholeMailRequest } from "./service/auth";

declare module "hono" {
  interface ContextVariableMap {
    mailRequest: MailRequestContext;
  }
}
/** All parameter resolvers, validators and services in this authenticated request see the same grant snapshot. */
export const requestContext = <E extends AuthContext>(c: Context<E>): MailRequestContext => {
  const known = c.get("mailRequest");
  if (known) return known;
  const authority = auth.getAuthority(c);
  const context = withOneAccessRead<WholeMailRequest>(
    {
      actor: authority.actor,
      accessSubject: authority.accessSubject,
      requestId: c.req.header("x-request-id") ?? null,
      signal: c.req.raw.signal,
      locale: getLocale(c),
    },
    authority,
  );
  c.set("mailRequest", context);
  return context;
};
