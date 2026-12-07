import type { AuthContext } from "@k2b/cloud/server";
import { getLocale } from "@k2b/cloud/server";
import { adminNavigation } from "@k2b/cloud/ssr";
import type { Context } from "hono";
import { accountMessages } from "./account/messages";
import { requestMessages } from "./requests/messages";

/** The admin bar with FreeIPA's sections, hosts, account requests and Linux IDs, the open one current. */
export const freeipaNavigation = <E extends AuthContext>(c: Context<E>, current: "hosts" | "requests" | "linux") => {
  const { t } = requestMessages.resolve([getLocale(c)]);
  const linux = accountMessages.resolve([getLocale(c)]).t.linuxIdentities;
  return adminNavigation(c, [
    { label: t.hosts, icon: "server", href: "/admin/freeipa", current: current === "hosts" },
    { label: t.requests, icon: "user-plus", href: "/admin/freeipa/requests", current: current === "requests" },
    { label: linux, icon: "terminal-2", href: "/admin/freeipa/linux-identities", current: current === "linux" },
  ]);
};
