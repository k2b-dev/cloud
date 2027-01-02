import type { AuthContext } from "@k2b/cloud/server";
import { getLocale, getTimeZone } from "@k2b/cloud/server";
import { accountsAppService as accountsService, coreSettings } from "@k2b/cloud/services";
import { Layout } from "@k2b/cloud/ssr";
import { dates } from "@k2b/stdlib";
import { ssr } from "../../config";
import { expectPerson } from "../../shared/actor";
import AccountsNavigation from "../AccountsNavigation.island";
import { accountsNavigationItems } from "../accounts-nav";
import { accountsMessages } from "../messages";
import { requestMessages } from "./messages";
import RequestsScreen from "./RequestsScreen.island";
import { requestRow, WEEK_MS } from "./request-rows";
import { parseRequestStatus, REQUESTS_PER_PAGE } from "./requests-url";

/**
 * Account requests on v2: the status is a view in the address (`status`, pending by default). The server sends the
 * first page; the list loads the next ones at its end.
 */
export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const timeZone = getTimeZone(c);
  const { t } = accountsMessages.resolve([locale]);
  const user = expectPerson(c);
  const freeIpaEnabled = Boolean(await coreSettings.get<boolean>("freeipa.enable"));
  const status = parseRequestStatus(c.req.query("status"));

  const [pendingRequests, requestsPage] = await Promise.all([
    accountsService.accountRequest.countPending(),
    accountsService.accountRequest.list({
      access: { userId: user.id, isAdmin: true },
      pagination: { page: 1, perPage: REQUESTS_PER_PAGE },
      filter: status === "all" ? { scope: "all" } : { status },
    }),
  ]);
  // what waits: the oldest pending request of the first page and how many have waited longer than a week
  const now = Date.now();
  const pending = requestsPage.items.filter((request) => request.status === "pending").map((request) => Date.parse(request.createdAt));
  const oldest = pending.length > 0 ? dates.formatDate(new Date(Math.min(...pending)), { locale, timeZone }) : null;
  const overdue = pending.filter((time) => now - time > WEEK_MS).length;
  const r = requestMessages.resolve([locale]).t;
  const requests = requestsPage.items.map((request) =>
    requestRow(request, { locale, timeZone, now, waited: (days) => r.waited({ days }) }),
  );

  return () => (
    <Layout
      c={c}
      fullWidth
      ui="v2"
      title={[{ title: t.start, href: "/" }, { title: t.accounts, href: "/app/accounts" }, { title: t.requests }]}
    >
      <AccountsNavigation items={accountsNavigationItems(t, { active: "requests", pendingRequests, isAdmin: true })} />
      <RequestsScreen
        status={status}
        requests={requests}
        total={requestsPage.total}
        timeZone={timeZone}
        freeIpaEnabled={freeIpaEnabled}
        oldest={oldest}
        overdue={overdue}
        pendingRequests={pendingRequests}
      />
    </Layout>
  );
});
