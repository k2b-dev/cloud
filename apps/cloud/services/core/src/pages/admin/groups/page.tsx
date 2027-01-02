import { type AuthContext, auth, getLocale } from "@k2b/cloud/server";
import { accountsAppService } from "@k2b/cloud/services";
import { isAdminUser, isGroupManagerUser } from "@k2b/cloud/shared";
import { AdminLayout, adminNavigation, getDisplayRuntimeContext } from "@k2b/cloud/ssr";
import { z } from "zod";
import { ssr } from "../../../config";
import GroupsScreen from "./GroupsScreen.island";
import { groupsMessages } from "./messages";
import { groupsSearch, recordState } from "./query";

/**
 * Administration › Anmeldung › Gruppen: every group for an administrator, the Core groups they manage for anyone else
 * who manages some, without the admin bar. `/admin/groups/:id` opens one beside the list.
 */
export const groupsPage = ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const { t } = groupsMessages.resolve([locale]);
  const { person: user } = auth.getCaller(c);
  if (!user) throw new Error("Only a person opens this page");
  const admin = isAdminUser(user);
  if (!admin && !isGroupManagerUser(user))
    return ssr.error(c, 403, {
      title: t.notManaging,
      description: t.notManagingText,
      action: { label: t.openGroups, href: "/app/accounts/groups" },
    });
  const actor = { userId: user.id, uid: user.uid, roles: user.roles, provider: user.provider };
  const params = new URL(c.req.url).searchParams;
  const search = groupsSearch(params);
  const id = c.req.param("id");
  const known = z.uuid().safeParse(id).data;
  const state = recordState(params);
  const [first, administrators, record, members] = await Promise.all([
    accountsAppService.group
      .directory({ actor, search: search || undefined })
      .then((result) => (result.ok ? result.data : null))
      .catch(() => null),
    admin
      ? accountsAppService.people
          .administrators({ actor })
          .then((result) => (result.ok ? result.data : null))
          .catch(() => null)
      : null,
    // a group that is not this reader's reads as missing, one that could not be read says so
    known
      ? accountsAppService.group
          .record({ actor, id: known })
          .then((result) => (result.ok ? { found: result.data, failed: false } : { found: null, failed: result.error.status >= 500 }))
          .catch(() => ({ found: null, failed: true }))
      : { found: null, failed: false },
    known
      ? accountsAppService.group
          .everyone({ actor, id: known, search: state.search || undefined })
          .then((result) => (result.ok ? result.data : null))
          .catch(() => null)
      : null,
  ]);
  return () => (
    <AdminLayout c={c} ui="v2" title={t.groups}>
      <GroupsScreen
        nav={admin ? adminNavigation(c) : null}
        search={search}
        first={first}
        administrators={administrators}
        apps={Object.fromEntries(
          getDisplayRuntimeContext(c).apps.map((app) => [app.id, { name: app.name, icon: app.icon.replace(/^ti ti-/, "") }]),
        )}
        open={id ? { id, record: record.found, failed: record.failed, members, ...state } : null}
      />
    </AdminLayout>
  );
});
