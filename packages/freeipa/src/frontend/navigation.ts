import type { AuthContext } from "@k2b/cloud/server";
import { getLocale } from "@k2b/cloud/server";
import { adminNavigation } from "@k2b/cloud/ssr";
import type { Context } from "hono";
import { requestMessages } from "./requests/messages";

/** The admin bar with FreeIPA's two sections, hosts and account requests, the open one current. */
export const freeipaNavigation = <E extends AuthContext>(c: Context<E>, current: "hosts" | "requests") => {
  const { t } = requestMessages.resolve([getLocale(c)]);
  return adminNavigation(c, [
    { label: t.hosts, icon: "server", href: "/admin/freeipa", current: current === "hosts" },
    { label: t.requests, icon: "user-plus", href: "/admin/freeipa/requests", current: current === "requests" },
  ]);
};
