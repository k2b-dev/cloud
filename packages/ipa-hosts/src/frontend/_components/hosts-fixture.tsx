import { LocaleProvider } from "@k2b/ui";
import type { NavProps } from "@k2b/ui/v2";
import HostsScreen from "./HostsScreen";
import { denseGroups, denseUngrouped, worstGroups, worstUngrouped } from "./hosts-fixture-data";

// Invented hosts for render and browser tests: no production data. `worst` carries long names, many MAC addresses and
// groups, missing fields and five-digit counts; `empty` has nothing mirrored yet; `overdue` missed its syncs.

export type HostsFixtureData = "normal" | "worst" | "empty" | "overdue";

const nav: NavProps = {
  title: "Administration",
  icon: "settings",
  groups: [{ items: [{ label: "Hosts", icon: "server", href: "/admin/ipa-hosts", current: true }] }],
};

const NORMAL_GROUPS = denseGroups();
const WORST_GROUPS = worstGroups();

/** `nav` is the shell's own admin navigation when the screen stands in the real page (dialog pictures). */
export const HostsFixture = (props: { search: string; data?: HostsFixtureData; nav?: NavProps }) => {
  const params = new URLSearchParams(props.search);
  const data = props.data ?? "normal";
  const groups = data === "worst" ? WORST_GROUPS : data === "empty" ? [] : NORMAL_GROUPS;
  const ungrouped = data === "worst" ? worstUngrouped() : data === "empty" ? [] : denseUngrouped();
  const everyHost = [...groups.flatMap((group) => group.hostDetails), ...ungrouped];
  const groupName = params.get("group");
  const fqdn = params.get("host");
  const filter = params.get("filter");
  return (
    <LocaleProvider locale="de">
      <HostsScreen
        nav={props.nav ?? nav}
        search={params.get("search") ?? ""}
        filter={filter === "ungrouped" || filter === "nokey" ? filter : null}
        grouping={params.get("by") === "none" ? "none" : "group"}
        figures={{
          hostsTotal: data === "worst" ? 123_456 : everyHost.length,
          ungroupedAll: data === "worst" ? 24_691 : ungrouped.length,
          groupsAll: data === "worst" ? 12_345 : groups.length,
          // twelve minutes ago (three hours for `overdue`), whatever day the picture is made
          lastSyncedAt: data === "empty" ? null : new Date(Date.now() - (data === "overdue" ? 180 : 12) * 60 * 1000).toISOString(),
          overdue: data === "overdue",
          withoutKeys: data === "worst" ? 3_210 : everyHost.filter((host) => host.sshFingerprints.length === 0).length,
          firstWithoutKeys:
            [...everyHost].sort((a, b) => a.fqdn.localeCompare(b.fqdn)).find((host) => host.sshFingerprints.length === 0)?.fqdn ?? null,
          firstUngrouped: [...ungrouped].sort((a, b) => a.fqdn.localeCompare(b.fqdn))[0]?.fqdn ?? null,
        }}
        cron="*/5 * * * *"
        accent="#7e22ce"
        groups={groups}
        ungrouped={ungrouped}
        paging={{ page: 1, pages: data === "worst" ? 124 : 1 }}
        group={(() => {
          if (!groupName) return null;
          const found = groups.find((group) => group.cn === groupName);
          return { cn: groupName, found: found ? { ...found, hostTotal: found.hostDetails.length } : null, paging: { page: 1, pages: 1 } };
        })()}
        host={fqdn ? { fqdn, found: everyHost.find((candidate) => candidate.fqdn === fqdn) ?? null } : null}
      />
    </LocaleProvider>
  );
};
