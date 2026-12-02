import { type AuthContext, expectUserBackedActor, getLocale, getTimeZone } from "@k2b/cloud/server";
import { accountsAppService } from "@k2b/cloud/services";
import { AdminLayout, adminNavigation } from "@k2b/cloud/ssr";
import { ssr } from "../../../config";
import { peopleMessages } from "./messages";
import PeopleScreen from "./PeopleScreen.island";
import { parsePeople, peopleQuery, serviceQuery } from "./query";
import { dayIn } from "./words";

/** Administration › Anmeldung › Personen: its figures, its first page and the names its filters show, all at once. */
export const peoplePage = ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const timeZone = getTimeZone(c);
  const user = expectUserBackedActor(c);
  const actor = { userId: user.id, uid: user.uid, roles: user.roles, provider: user.provider };
  const state = parsePeople(peopleQuery(locale), new URL(c.req.url).searchParams);
  const now = new Date();
  const groupIds = state.filters["member-of"];
  const [overview, first, groups] = await Promise.all([
    accountsAppService.people
      .overview({ actor, today: dayIn(now.toISOString(), timeZone), now })
      .then((result) => (result.ok ? result.data : null))
      .catch(() => null),
    accountsAppService.people
      .list({ actor, query: serviceQuery(state), now })
      .then((result) => (result.ok ? result.data : null))
      .catch(() => null),
    groupIds?.length
      ? accountsAppService.group
          .list({ pagination: { page: 1, perPage: groupIds.length }, scope: { mode: "all", ids: [...groupIds] } })
          .catch(() => null)
      : null,
  ]);
  return () => (
    <AdminLayout c={c} ui="v2" title={peopleMessages.resolve([locale]).t.people}>
      <PeopleScreen
        nav={adminNavigation(c)}
        state={state}
        first={first}
        overview={overview}
        groupNames={(groups?.items ?? []).map((group) => ({ value: group.id, label: group.name }))}
        now={now.toISOString()}
        timeZone={timeZone}
      />
    </AdminLayout>
  );
});
