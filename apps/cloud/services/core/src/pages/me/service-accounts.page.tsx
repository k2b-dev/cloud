import { PERSON_SERVICE_ACCOUNTS_PAGE_SIZE } from "@k2b/cloud/account/service-accounts";
import { createPagination, parsePagination } from "@k2b/cloud/contracts";
import { type AuthContext, getDateConfig, getLocale } from "@k2b/cloud/server";
import { hasReservedEmergencyUid } from "@k2b/cloud/services/accounts/identity";
import { personServiceAccounts } from "@k2b/cloud/services/person-service-accounts";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../../config";
import { accountUserView } from "./account-view";
import { accountMessages } from "./messages";
import ServiceAccountsScreen from "./ServiceAccountsScreen.island";

/** The accounts through which a person's scripts, tools and other programs sign in, each with its key. */
export default ssr<AuthContext>(async (c) => {
  const user = c.get("user");
  const { t } = accountMessages.resolve([getLocale(c)]);
  const page = parsePagination({ page: 1, per_page: PERSON_SERVICE_ACCOUNTS_PAGE_SIZE });
  const { items, total } = await personServiceAccounts.list({ userId: user.id, page });
  const now = new Date();
  return () => (
    <Layout
      c={c}
      fullWidth
      ui="v2"
      title={[{ title: t.start, href: "/" }, { title: t.account, href: "/me" }, { title: t.serviceAccounts }]}
    >
      <ServiceAccountsScreen
        user={accountUserView(user, t, now)}
        person={{ id: user.id, name: user.displayName || user.uid, avatarHash: user.avatarHash }}
        initial={{ items, pagination: createPagination(page, total) }}
        now={now.toISOString()}
        timeZone={getDateConfig(c).timeZone ?? "UTC"}
        mayCreate={!hasReservedEmergencyUid(user)}
      />
    </Layout>
  );
});
