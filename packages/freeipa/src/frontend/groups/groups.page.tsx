import { type AuthContext, getLocale } from "@k2b/cloud/server";
import { getDisplayRuntimeContext, Layout } from "@k2b/cloud/ssr";
import { groupService } from "../../backend/groups";
import { ssr } from "../../config";
import type { GroupsProblem, GroupsScope, GroupsScreenProps } from "./GroupsScreen";
import GroupsScreen from "./GroupsScreen.island";
import { groupMessages } from "./messages";

const SCOPES: readonly GroupsScope[] = ["all", "managed", "member", "direct"];
const problemOf = (code: string): GroupsProblem => (code === "facts_unavailable" || code === "not_owner" ? code : "unavailable");

/**
 * `/app/freeipa/groups` and `/app/freeipa/groups/:id`: the directory's groups, and one of them open beside the list.
 * The list's first page and the open group (its first members of the chosen kind) come from the server, so the
 * first picture is the whole page without a loader; the address holds the view (`scope`), the `search`, the open
 * group and `members=direct`, and `deleted` with `name` for a group Cloud still applies after deleting it.
 */
export const groupsPage = ssr<AuthContext>(async (c) => {
  // the person in their own name, as the group API answers it: a credential that acts for them sees no groups here
  const signedIn = c.get("actor");
  if (signedIn?.kind !== "user") return ssr.error(c, 404);
  const actor = { userId: signedIn.user.id, roles: signedIn.user.roles };
  const { t } = groupMessages.resolve([getLocale(c)]);
  const params = new URL(c.req.url).searchParams;
  const scope = SCOPES.find((entry) => entry === params.get("scope")) ?? "all";
  const search = (params.get("search") ?? "").trim().slice(0, 255);
  const id = c.req.param("id");
  const direct = params.get("members") === "direct";
  const deletedId = params.get("deleted");
  const [listed, opened, gone] = await Promise.all([
    groupService.list(actor, { scope, ...(search ? { search } : {}) }).catch(() => null),
    id ? groupService.overview(actor, id, { direct }).catch(() => null) : null,
    deletedId ? groupService.pending(actor, deletedId).catch(() => null) : null,
  ]);
  const list: GroupsScreenProps["list"] = listed?.ok ? listed.data : { problem: problemOf(listed?.error.code ?? "unavailable") };
  const props: GroupsScreenProps = {
    admin: actor.roles.includes("admin"),
    scope,
    search,
    list,
    open: id ? { id, direct, overview: opened?.ok ? opened.data : null } : null,
    deleted:
      deletedId && gone?.ok && gone.data.changes > 0
        ? { id: deletedId, name: (params.get("name") ?? "").slice(0, 255), people: gone.data.people }
        : null,
    apps: Object.fromEntries(
      getDisplayRuntimeContext(c).apps.map((app) => [
        app.id,
        { name: app.name, icon: app.icon.replace(/^ti ti-/, ""), color: app.appearance?.accent ?? null },
      ]),
    ),
  };
  return () => (
    <Layout c={c} fullWidth ui="v2" title={opened?.ok ? `${opened.data.group.handle} · ${t.title}` : t.title}>
      <GroupsScreen {...props} />
    </Layout>
  );
});
