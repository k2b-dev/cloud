import { type AuthContext, auth, getLocale, getTimeZone } from "@k2b/cloud/server";
import { accountsAppService, appApproval, coreSettings, pwaDevices, serviceAccountCredentials } from "@k2b/cloud/services";
import { groupDisplayName } from "@k2b/cloud/shared";
import { AdminLayout, adminNavigation } from "@k2b/cloud/ssr";
import { z } from "zod";
import { ssr } from "../../../config";
import { peopleMessages } from "./messages";
import PeopleScreen from "./PeopleScreen.island";
import type { OpenPerson } from "./PersonRecordPane";
import { parsePeople, peopleQuery, serviceQuery } from "./query";
import { dayIn } from "./words";

const KEYS = 50;

/** The account an address names, with what it signs in with; a part that could not be read does not take the rest along. */
const openPerson = async (
  id: string,
  actor: Parameters<typeof accountsAppService.people.record>[0]["actor"],
  now: Date,
): Promise<OpenPerson> => {
  const none = { id, record: null, failed: false, confirming: null, phones: null, keys: null };
  if (!z.uuid().safeParse(id).success) return none;
  const admin = { userId: actor.userId, admin: true };
  const [record, confirming, phones, keys] = await Promise.all([
    accountsAppService.people
      .record({ actor, id, now })
      .then((result) => (result.ok ? { found: result.data, failed: false } : { found: null, failed: result.error.status >= 500 }))
      .catch(() => ({ found: null, failed: true })),
    appApproval.listUserDevices(admin, id).catch(() => null),
    pwaDevices.listUserDevices(admin, id).catch(() => null),
    // the keys of a person's accounts, or of the service account itself
    Promise.all([
      serviceAccountCredentials.listOverview({
        pagination: { page: 1, perPage: KEYS },
        filter: { userId: id, owner: "person", ownAccountsOfPeople: "include", credentialStatus: "active" },
      }),
      serviceAccountCredentials.listOverview({
        pagination: { page: 1, perPage: KEYS },
        filter: { serviceAccountId: id, credentialStatus: "active" },
      }),
    ]).catch(() => null),
  ]);
  if (!record.found) return { ...none, failed: record.failed };
  const own = keys?.[record.found.kind === "service_account" ? 1 : 0] ?? null;
  const device = (entry: { id: string; name: string; createdAt: string; lastUsedAt: string | null }) => ({
    id: entry.id,
    name: entry.name,
    createdAt: entry.createdAt,
    lastUsedAt: entry.lastUsedAt,
  });
  return {
    id,
    record: record.found,
    failed: false,
    confirming: confirming?.map(device) ?? null,
    phones: phones?.map(device) ?? null,
    keys: own && {
      total: own.total,
      items: own.items.map((key) => ({
        id: key.id,
        name: key.name,
        account: key.serviceAccount.name,
        state: key.state,
        prefix: `cld_${key.tokenPrefix}…`,
        lastUsedAt: key.lastUsedAt ? new Date(key.lastUsedAt).toISOString() : null,
        expiresAt: key.expiresAt ? new Date(key.expiresAt).toISOString() : null,
      })),
    },
  };
};

/** Administration › Anmeldung › Personen: its figures, its first page and the names its filters show, all at once. */
export const peoplePage = ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const timeZone = getTimeZone(c);
  const { person: user } = auth.getCaller(c);
  if (!user) throw new Error("Only an administrator opens this page");
  const actor = { userId: user.id, uid: user.uid, roles: user.roles, provider: user.provider };
  const state = parsePeople(peopleQuery(locale), new URL(c.req.url).searchParams);
  const now = new Date();
  const groupIds = state.filters["member-of"];
  const id = c.req.param("id");
  const [overview, first, groups, open, personDays, guestDays] = await Promise.all([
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
    id ? openPerson(id, actor, now) : null,
    coreSettings.get<number>("user.account.local_user_expires_days"),
    coreSettings.get<number>("user.account.local_guest_expires_days"),
  ]);
  return () => (
    <AdminLayout c={c} ui="v2" title={peopleMessages.resolve([locale]).t.people}>
      <PeopleScreen
        nav={adminNavigation(c)}
        state={state}
        first={first}
        overview={overview}
        groupNames={(groups?.items ?? []).map((group) => ({ value: group.id, label: groupDisplayName(group, locale), meta: group.name }))}
        open={open}
        now={now.toISOString()}
        timeZone={timeZone}
        defaultDays={{ person: personDays, guest: guestDays }}
      />
    </AdminLayout>
  );
});
