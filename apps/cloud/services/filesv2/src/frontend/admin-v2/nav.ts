import { getLocale } from "@k2b/cloud/server";
import { adminNavigation } from "@k2b/cloud/ssr";
import type { AdminView } from "../admin-location";
import { filesAdminMessages } from "./messages";

type NavContext = Parameters<typeof adminNavigation>[0] & Parameters<typeof getLocale>[0];

/**
 * The admin bar with the five views of the Files administration as entries under Files; the open one is current. The
 * storages (people, groups, machines, archive) are one entry.
 */
export const filesAdminNav = (c: NavContext, view: AdminView) => {
  const t = filesAdminMessages.resolve([getLocale(c)]).t;
  const storages = view === "directories" || view === "archive" || view === "machines";
  const section = (target: "directories" | "shares" | "activity" | "templates" | "settings", label: string, icon: string) => ({
    label,
    icon,
    href: target === "directories" ? "/admin/filesv2" : `/admin/filesv2?view=${target}`,
    current: target === "directories" ? storages : view === target,
  });
  return adminNavigation(c, [
    section("directories", t.storages, "folders"),
    section("shares", t.shares, "world-share"),
    section("activity", t.activity, "history"),
    section("templates", t.templates, "file-description"),
    section("settings", t.settings, "settings"),
  ]);
};
