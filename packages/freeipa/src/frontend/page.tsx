import { type AuthContext, getLocale } from "@k2b/cloud/server";
import { AdminLayout } from "@k2b/cloud/ssr";
import { ACCENT, ssr } from "../config";
import { createPagination } from "../contracts";
import { ipaHostsService } from "../service";
import HostsScreen from "./_components/HostsScreen.island";
import { hostMessages } from "./messages";
import { freeipaNavigation } from "./navigation";

const PER_PAGE = 100;
const GROUP_HOSTS_PER_PAGE = 50;

/** A page number from the address: a whole number from 1 whose offset the database can still take, else 1. */
const pageOf = (raw: string | undefined, perPage: number) => {
  const page = Number(raw ?? "1");
  return Number.isSafeInteger(page) && page > 0 && Number.isSafeInteger((page - 1) * perPage) ? page : 1;
};

/** How many pages `total` items fill, at least one. */
const pagesOf = (total: number, perPage: number) => Math.max(1, Math.ceil(total / perPage));

/** The minutes between two runs of a common cron (every N minutes, every minute, hourly), else null. */
const cronMinutes = (cron: string | null) => {
  const value = cron?.trim() ?? "";
  const every = /^\*\/(\d+) \* \* \* \*$/.exec(value);
  if (every) return Number(every[1]);
  if (value === "* * * * *") return 1;
  if (/^\d+ \* \* \* \*$/.test(value)) return 60;
  return null;
};

/**
 * Hosts on v2: the mirror's band, then every host under its host group (`page` of groups), the hosts without a group
 * first; `filter=ungrouped|nokey` narrows the list, `by=none` lists the hosts flat, `search` searches. An open group
 * (`group=<cn>`) or host (`host=<fqdn>`) is read on its own, so it stays open on any page and with any search.
 */
export default ssr<AuthContext>(async (c) => {
  // the old view of the hosts without a group is the filter now
  if (c.req.query("tab") === "ungrouped") {
    const url = new URL(c.req.url);
    url.searchParams.delete("tab");
    url.searchParams.delete("ungrouped_page");
    url.searchParams.set("filter", "ungrouped");
    return c.redirect(`${url.pathname}${url.search}`, 301);
  }
  const { t } = hostMessages.resolve([getLocale(c)]);
  const filterParam = c.req.query("filter");
  const filter = filterParam === "ungrouped" || filterParam === "nokey" ? filterParam : null;
  const grouping = c.req.query("by") === "none" ? "none" : "group";
  const page = pageOf(c.req.query("page"), PER_PAGE);
  const search = c.req.query("search")?.trim().slice(0, 200) ?? "";
  const groupName = c.req.query("group")?.trim().slice(0, 255) || null;
  const fqdn = c.req.query("host")?.trim().slice(0, 253) || null;
  const hostsPage = pageOf(c.req.query("hosts_page"), GROUP_HOSTS_PER_PAGE);

  const [groupsPage, ungroupedHosts, stats, cron, openGroup, openHost] = await Promise.all([
    ipaHostsService.hostgroup.listWithHosts({ pagination: { page, perPage: PER_PAGE }, filter: { query: search || undefined } }),
    ipaHostsService.host.listUngrouped({ pagination: { page: 1, perPage: PER_PAGE }, filter: { query: search || undefined } }),
    ipaHostsService.stats(),
    // the schedule in words beside the last sync; without it the band still stands
    ipaHostsService.sync.getCron().catch(() => null),
    // an open record is read by its exact name, so it opens on any page, with any search, among any number of names
    // a group of any size opens with one page of its hosts
    groupName ? ipaHostsService.hostgroup.getWithHosts({ cn: groupName, page: hostsPage, perPage: GROUP_HOSTS_PER_PAGE }) : null,
    fqdn ? ipaHostsService.host.get({ fqdn }) : null,
  ]);
  // A page past the end (a list that shrank, an old link) opens the last page instead of an empty one.
  const last = {
    page: pagesOf(groupsPage.total, PER_PAGE),
    hosts_page: pagesOf(openGroup?.hostTotal ?? 0, GROUP_HOSTS_PER_PAGE),
  };
  const past = (
    [
      ["page", page],
      ["hosts_page", hostsPage],
    ] as const
  ).filter(([name, value]) => value > last[name] && (name !== "hosts_page" || openGroup));
  if (past.length > 0) {
    const url = new URL(c.req.url);
    for (const [name] of past) url.searchParams.set(name, String(last[name]));
    return c.redirect(`${url.pathname}${url.search}`, 302);
  }
  const pagination = createPagination({ page, perPage: PER_PAGE, offset: (page - 1) * PER_PAGE }, groupsPage.total);
  // a sync that missed three runs of its schedule is overdue; worked out here, so both renders agree
  const interval = cronMinutes(cron);
  const overdue =
    stats.lastSyncedAt !== null && interval !== null && Date.now() - new Date(stats.lastSyncedAt).getTime() > 3 * interval * 60_000;

  return () => (
    <AdminLayout c={c} ui="v2" title={t.hosts}>
      <HostsScreen
        nav={freeipaNavigation(c, "hosts")}
        search={search}
        filter={filter}
        grouping={grouping}
        figures={{
          hostsTotal: stats.hostsTotal,
          groupsAll: stats.hostgroupsTotal,
          ungroupedAll: stats.hostsUngrouped,
          lastSyncedAt: stats.lastSyncedAt,
          overdue,
          withoutKeys: stats.hostsWithoutKeys,
          firstWithoutKeys: stats.firstWithoutKeys,
          firstUngrouped: stats.firstUngrouped,
        }}
        cron={cron}
        accent={ACCENT}
        groups={groupsPage.items}
        ungrouped={ungroupedHosts.items}
        paging={{ page: pagination.page, pages: pagination.total_pages }}
        group={
          groupName
            ? {
                cn: groupName,
                found: openGroup,
                paging: { page: hostsPage, pages: last.hosts_page },
              }
            : null
        }
        host={fqdn ? { fqdn, found: openHost } : null}
      />
    </AdminLayout>
  );
});
