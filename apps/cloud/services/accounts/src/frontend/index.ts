import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { type Context, Hono } from "hono";
import { ssr } from "../config";
import notificationRecordPage from "./activity/notification.page";
import activityPage from "./activity/page";
import auditPage from "./audit/page";
import deletedAccountsPage from "./deleted-accounts/page";
import groupDetailPage from "./groups/detail/page";
import groupsPage from "./groups/page";
import groupRelationsPage from "./groups/relations/page";
import notificationDetailPage from "./notifications/detail.page";
import notificationsPage from "./notifications/page";
import formerAccountPage from "./organization-accounts/detail.page";
import landingPage from "./page";
import remindersPage from "./reminders/page";
import requestsPage from "./requests/page";
import { legacyApiKeysHref } from "./service-accounts/query";
import userDetailPage from "./users/detail/page";
import usersNewPage from "./users/new/page";
import usersPage from "./users/page";
import { legacyDuplicateEmailsHref, legacyServiceAccountsHref } from "./users/query";

/**
 * The account list replaced the list of service accounts, the duplicate address page and the API key list (whose keys each record
 * shows now): their addresses, the older `/service-accounts` ones with any sub-path included, open its views, params kept.
 */
const movedToAccountList = (to: (params: URLSearchParams) => string) => (c: Context<AuthContext>) =>
  c.redirect(to(new URL(c.req.url).searchParams), 301);

export default new Hono<AuthContext>()
  .use("/", middleware.noTransform())
  .use("/groups/:id", middleware.noTransform())
  .use("/groups/:id/*", middleware.noTransform())
  .use("/agents", middleware.noTransform())
  .use("/agents/*", middleware.noTransform())
  .use("/api-keys", middleware.noTransform())
  .use("/api-keys/*", middleware.noTransform())
  .use("/users", middleware.noTransform())
  .use("/users/*", middleware.noTransform())
  .use("/duplicate-emails", middleware.noTransform())
  .use("/duplicate-emails/*", middleware.noTransform())
  .use("/deleted-accounts", middleware.noTransform())
  .use("/deleted-accounts/*", middleware.noTransform())
  .use("/reminders", middleware.noTransform())
  .use("/reminders/*", middleware.noTransform())
  .use("/audit", middleware.noTransform())
  .use("/audit/*", middleware.noTransform())
  .use("/requests", middleware.noTransform())
  .use("/requests/*", middleware.noTransform())
  .use("/notifications/*", middleware.noTransform())
  .use("/activity", middleware.noTransform())
  .use("/activity/*", middleware.noTransform())
  .get("/", auth.requireRole("user", ssr.access), ...landingPage)
  .get("/duplicate-emails", movedToAccountList(legacyDuplicateEmailsHref))
  .get("/users", auth.requireRole("admin", ssr.access), ...usersPage)
  .get("/users/new", auth.requireRole("admin", ssr.access), ...usersNewPage)
  .get("/users/:id", auth.requireRole("admin", ssr.access), ...userDetailPage)
  .get("/requests", auth.requireRole("admin", ssr.access), ...requestsPage)
  .get("/audit", auth.requireRole("admin", ssr.access), ...auditPage)
  // The API key list's addresses, old bookmarks and links lead to the account list.
  .get("/api-keys", movedToAccountList(legacyApiKeysHref))
  .get("/api-keys/*", movedToAccountList(legacyApiKeysHref))
  .get("/service-accounts", movedToAccountList(legacyApiKeysHref))
  .get("/service-accounts/*", movedToAccountList(legacyApiKeysHref))
  .get("/agents", movedToAccountList(legacyServiceAccountsHref))
  .get("/agents/:id", auth.requireRole("admin", ssr.access), ...formerAccountPage)
  // Aktivität: the audit log, notifications, reminders and deleted accounts as one list; their old pages redirect here.
  .get("/activity", auth.requireRole("admin", ssr.access), ...activityPage)
  .get("/activity/notifications/:id", auth.requireRole("admin", ssr.access), ...notificationRecordPage)
  .get("/notifications", auth.requireRole("admin", ssr.access), ...notificationsPage)
  .get("/notifications/:id", auth.requireRole("admin", ssr.access), ...notificationDetailPage)
  .get("/deleted-accounts", auth.requireRole("admin", ssr.access), ...deletedAccountsPage)
  .get("/reminders", auth.requireRole("admin", ssr.access), ...remindersPage)
  .get("/groups", auth.requireRole("user", ssr.access), ...groupsPage)
  .get("/groups/relations", auth.requireRole("admin", ssr.access), ...groupRelationsPage)
  .get("/groups/:id", auth.requireRole("user", ssr.access), ...groupDetailPage);
