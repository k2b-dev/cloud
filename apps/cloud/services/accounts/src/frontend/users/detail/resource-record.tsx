import type { AdminServiceAccount } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { getLocale, getTimeZone } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import type { Context } from "hono";
import AccountsNavigation from "../../AccountsNavigation.island";
import { accountsNavigationItems } from "../../accounts-nav";
import { accountsMessages } from "../../messages";
import { firstKeyPage } from "../../service-accounts/account-keys.server";
import ResourceScreen from "./ResourceScreen.island";

/**
 * The record of a service account of an object at `/app/accounts/users/:id`: the account and its keys, the first page
 * read through the service the key section pages with. The caller resolved the account on the administrators' route and
 * checked its owner.
 */
export const renderResourceRecord = async <E extends AuthContext>(c: Context<E>, account: AdminServiceAccount, pendingRequests: number) => {
  const { locale, t } = accountsMessages.resolve([getLocale(c)]);
  const timeZone = getTimeZone(c);
  // the open requests badge came with the record's first round
  const keys = await firstKeyPage({ kind: "object", id: account.id }, { locale, timeZone }, c.req.query("key"));
  return () => (
    <Layout
      c={c}
      fullWidth
      ui="v2"
      title={[
        { title: t.start, href: "/" },
        { title: t.accounts, href: "/app/accounts" },
        { title: t.users, href: "/app/accounts/users" },
        { title: account.name },
      ]}
    >
      <AccountsNavigation items={accountsNavigationItems(t, { active: "users", pendingRequests, isAdmin: true })} />
      <ResourceScreen
        account={{
          id: account.id,
          name: account.name,
          status: account.status,
          waitsForApp: account.waitsForApp,
          object: account.owner.kind === "resource" ? account.owner.ref : null,
          ofApp: account.managedBy !== null && account.owner.kind === "resource" && account.owner.ref.type === "cloud.app",
        }}
        keys={keys}
        timeZone={timeZone}
        pendingRequests={pendingRequests}
      />
    </Layout>
  );
};
