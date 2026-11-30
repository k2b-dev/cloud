import { formatRelative } from "@k2b/cloud/shared";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { useLocale } from "@k2b/ui";
import {
  Button,
  Canvas,
  confirm,
  Dialog,
  Field,
  Icon,
  Input,
  Lookup,
  Menu,
  type NavProps,
  Notice,
  Pane,
  Text,
  useToast,
} from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { createSignal, For, Index, type JSX, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { type IpaHost, type IpaHostgroup, normalizeMacAddress } from "@/contracts";
import { hostMessages } from "../messages";
import { readFingerprint } from "./ssh-fingerprint";

/** What the list shows: every host, only those without a group, or only those without an SSH key. */
export type HostsFilter = "ungrouped" | "nokey";
/** How the list stands: under their host groups, or one flat list by name. */
export type HostsGrouping = "group" | "none";

type Group = IpaHostgroup & { hostDetails: IpaHost[] };

export type HostsScreenProps = {
  nav: NavProps;
  search: string;
  filter: HostsFilter | null;
  grouping: HostsGrouping;
  /** The whole mirror for the band: its size, its last sync and what needs a hand, whatever the list shows. */
  figures: {
    hostsTotal: number;
    groupsAll: number;
    ungroupedAll: number;
    lastSyncedAt: string | null;
    /** The last sync is more than three runs of the schedule ago (worked out by the server, so both renders agree). */
    overdue: boolean;
    withoutKeys: number;
    firstWithoutKeys: string | null;
    firstUngrouped: string | null;
  };
  /** The sync schedule as cron, null when it could not be read. */
  cron: string | null;
  /** The colour of the host mirror: its figure and group signs carry it inside the Administration shell. */
  accent: string;
  groups: Group[];
  ungrouped: IpaHost[];
  /** Pages of host groups. */
  paging: { page: number; pages: number };
  /** The group open beside the list (`group=<cn>`), read on its own; `found` is null when there is none. */
  group: {
    cn: string;
    found: (Group & { hostTotal: number }) | null;
    paging: { page: number; pages: number };
  } | null;
  /** The host open beside the list (`host=<fqdn>`), read on its own. */
  host: { fqdn: string; found: IpaHost | null } | null;
};

const PATH = "/admin/ipa-hosts";
const MAC_ADDRESS = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const LOGS = "/admin/observability/logs?source=ipa-hosts:sync";

/** The sign of a host's system: a brand where Tabler has one, a router for RouterOS, else a server. */
const osIcon = (os: string | null) =>
  !os
    ? "server"
    : /debian/i.test(os)
      ? "brand-debian"
      : /ubuntu/i.test(os)
        ? "brand-ubuntu"
        : /fedora|red hat|rhel|rocky|alma/i.test(os)
          ? "brand-redhat"
          : /windows/i.test(os)
            ? "brand-windows"
            : /routeros/i.test(os)
              ? "router"
              : /raspberry/i.test(os)
                ? "cpu"
                : "server";

/** A host's name as the list shows it: the short name strong, the domain quiet. */
const splitName = (fqdn: string) => {
  const dot = fqdn.indexOf(".");
  return dot > 0 ? [fqdn.slice(0, dot), fqdn.slice(dot)] : [fqdn, ""];
};

const byName = (a: IpaHost, b: IpaHost) => a.fqdn.localeCompare(b.fqdn);

/** A key's type without the `ssh-` of its algorithm name, as the mockup writes it: `ed25519`, `rsa`. */
const keyType = (type: string | null | undefined) => type?.replace(/^ssh-/, "") ?? null;

/**
 * Hosts on v2, ported from the approved mockup cloud-dev/ipa-hosts-v2 v9 (styles/hosts.port.css): the mirror's size
 * with its last sync and what needs a hand, then every host under its host group in one dense table; a host or a
 * group opens beside it with a tinted head. Everything comes with the first HTML; the address holds the filter, the
 * search, the page and what is open.
 */
export default function HostsScreen(props: HostsScreenProps) {
  const locale = useLocale();
  const t = () => hostMessages.resolve([locale()]).t;
  const toast = useToast();
  const number = (value: number) => value.toLocaleString(locale());
  /** A quiet copy symbol beside a value; the toast says when it is on the clipboard. */
  const CopyName = (copy: { value: string; label: string }) => (
    <span class="ih-cpy">
      <Button
        variant="ghost"
        icon="copy"
        label={copy.label}
        onClick={() =>
          void navigator.clipboard
            ?.writeText(copy.value)
            .then(() => toast(t().copied, { status: "ok" }))
            .catch(() => toast(t().notDone, { status: "bad" }))
        }
      />
    </span>
  );

  /** The address of this view with some parameters changed; open records close unless they are named. */
  const href = (change: {
    search?: string;
    filter?: HostsFilter | null;
    grouping?: HostsGrouping;
    page?: number;
    group?: string | null;
    host?: string | null;
    hostsPage?: number;
  }) => {
    const params = new URLSearchParams();
    const search = change.search ?? props.search;
    if (search) params.set("search", search);
    const filter = change.filter === undefined ? props.filter : change.filter;
    if (filter) params.set("filter", filter);
    const grouping = change.grouping ?? props.grouping;
    if (grouping === "none") params.set("by", "none");
    const page = change.page ?? (change.search !== undefined || change.filter !== undefined ? 1 : props.paging.page);
    if (page > 1) params.set("page", String(page));
    if (change.group) params.set("group", change.group);
    if (change.group && (change.hostsPage ?? 1) > 1) params.set("hosts_page", String(change.hostsPage));
    if (change.host) params.set("host", change.host);
    const text = params.toString();
    return text ? `${PATH}?${text}` : PATH;
  };
  const openGroup = () => props.group?.cn ?? null;
  const when = (iso: string) => formatRelative(iso, { locale: locale() });

  // ── Deeds ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const [busy, setBusy] = createSignal(false);
  const [failure, setFailure] = createSignal<string | null>(null);
  // the next picture shows what the deed did; a toast before the page is replaced would never be seen
  const done = (next?: string) => {
    if (next) location.assign(next);
    else location.reload();
  };
  const run = async (deed: () => Promise<{ ok: boolean }>, next?: string) => {
    const response = await deed().catch(() => null);
    if (!response?.ok) {
      toast(t().notDone, { status: "bad", retry: () => void run(deed, next) });
      return false;
    }
    done(next);
    return true;
  };

  // a sync changes nothing in FreeIPA, so it starts at once; the sync line says it runs and offers its logs
  const [syncing, setSyncing] = createSignal(false);
  const sync = async () => {
    const response = await apiClient.sync.$post().catch(() => null);
    if (!response?.ok) {
      toast(t().notDone, { status: "bad", retry: () => void sync() });
      return;
    }
    setSyncing(true);
    toast(t().syncRunning, { status: "ok" });
  };

  // the sync schedule: read when its dialog opens
  const [schedule, setSchedule] = createSignal<{ cron: string; timezone: string; loaded: boolean } | null>(null);
  const openSchedule = async () => {
    setFailure(null);
    const response = await apiClient.settings["sync-cron"].$get().catch(() => null);
    if (response?.ok) setSchedule({ ...(await response.json()), loaded: true });
    else {
      // without the stored schedule there is nothing to change: saving a guess would overwrite it
      setSchedule({ cron: "", timezone: "", loaded: false });
      setFailure(t().scheduleLoadFailed);
    }
  };
  const saveSchedule = async () => {
    const value = schedule();
    if (!value?.loaded || !value.cron.trim()) return;
    setBusy(true);
    const response = await apiClient.settings["sync-cron"].$put({ json: { cron: value.cron.trim() } }).catch(() => null);
    setBusy(false);
    if (!response?.ok) return setFailure(t().failedSaveSchedule);
    setSchedule(null);
    done();
  };

  // a host group: new or edited, name and description
  const [groupDraft, setGroupDraft] = createSignal<{ cn: string | null; name: string; description: string } | null>(null);
  const newGroup = () => (setFailure(null), setGroupDraft({ cn: null, name: "", description: "" }));
  const saveGroup = async () => {
    const draft = groupDraft();
    if (!draft) return;
    if (draft.cn === null && !draft.name.trim()) return setFailure(t().failedCreateGroup);
    setBusy(true);
    const response = await (draft.cn === null
      ? apiClient.hostgroups.$post({ json: { name: draft.name.trim(), description: draft.description.trim() || undefined } })
      : apiClient.hostgroups[":cn"].$patch({ param: { cn: draft.cn }, json: { description: draft.description } })
    ).catch(() => null);
    setBusy(false);
    if (!response?.ok) return setFailure(draft.cn === null ? t().failedCreateGroup : t().failedUpdateGroup);
    setGroupDraft(null);
    done(draft.cn === null ? href({ group: draft.name.trim() }) : undefined);
  };
  const deleteGroup = async (cn: string) => {
    if (!(await confirm({ title: t().deleteGroup, description: t().deleteGroupConfirm({ name: cn }), confirm: t().delete }))) return;
    await run(() => apiClient.hostgroups[":cn"].$delete({ param: { cn } }), href({ group: null }));
  };

  // a host: description, place, MAC addresses
  const [hostDraft, setHostDraft] = createSignal<{ description: string; locality: string; location: string; macs: string[] } | null>(null);
  const [macErrors, setMacErrors] = createSignal<string[]>([]);
  const editHost = (host: IpaHost) => {
    setFailure(null);
    setMacErrors([]);
    setHostDraft({ description: host.description ?? "", locality: host.locality ?? "", location: host.location ?? "", macs: [...host.macAddress] });
  };
  const saveHost = async (fqdn: string) => {
    const draft = hostDraft();
    if (!draft) return;
    const macs = draft.macs.map((value) => normalizeMacAddress(value));
    const errors = macs.map((value, index) =>
      !value ? t().macRequired : !MAC_ADDRESS.test(value) ? t().macFormat : macs.indexOf(value) !== index ? t().duplicateMac : "",
    );
    setMacErrors(errors);
    if (errors.some(Boolean)) return;
    setBusy(true);
    const response = await apiClient[":fqdn"]
      .$patch({
        param: { fqdn },
        json: { description: draft.description, locality: draft.locality, location: draft.location, macAddress: macs },
      })
      .catch(() => null);
    setBusy(false);
    if (!response?.ok) return setFailure(t().failedUpdateHost);
    setHostDraft(null);
    done();
  };
  // deleting always asks: the host goes in FreeIPA, and the question names the groups it leaves
  const deleteHost = async (host: IpaHost) => {
    const description =
      host.memberofHostgroup.length > 0
        ? t().deleteHostLosing({ host: host.fqdn, groups: host.memberofHostgroup.join(", ") })
        : t().deleteHostNoGroups({ host: host.fqdn });
    if (!(await confirm({ title: t().deleteHost, description, confirm: t().deleteHost }))) return;
    await run(() => apiClient[":fqdn"].$delete({ param: { fqdn: host.fqdn } }), href({ host: null, group: openGroup() }));
  };
  const removeFromGroup = async (fqdn: string, group: string) => {
    const agreed = await confirm({
      title: t().removeFromGroup,
      description: t().removeFromGroupConfirm({ host: fqdn, group }),
      confirm: t().remove,
    });
    if (agreed) await run(() => apiClient[":fqdn"].hostgroups.$delete({ param: { fqdn }, json: { hostgroup: group } }));
  };
  // adding a host to groups: the groups are searched as the person types
  const [adding, setAdding] = createSignal<string[] | null>(null);
  const loadGroups = (exclude: () => readonly string[]) => async (text: string, context: { signal: AbortSignal; limit: number }) => {
    if (!text.trim()) return { items: [] };
    const response = await apiClient.hostgroups.search.$get(
      { query: { q: text.trim(), exclude: exclude().join(",") } },
      { init: { signal: context.signal } },
    );
    if (!response.ok) throw new Error(t().failedSearchGroups);
    const data = await response.json();
    return {
      items: data.hostgroups
        .slice(0, context.limit)
        .map((group): LookupItem => ({ value: group.cn, label: group.cn, meta: group.description ?? undefined })),
    };
  };
  // groups a host was added to while the dialog is open: the search no longer offers them, and closing shows them
  const [added, setAdded] = createSignal<string[]>([]);
  /**
   * Adds the host to every chosen group, one request each. Those that worked leave the choice; those that failed stay
   * chosen and are named, so "Hinzufügen" again sends only them. Closing the dialog after any success shows the result.
   */
  const addToGroups = async (fqdn: string) => {
    const chosen = adding() ?? [];
    if (chosen.length === 0) return;
    setBusy(true);
    const failed: string[] = [];
    for (const hostgroup of chosen) {
      const response = await apiClient[":fqdn"].hostgroups.$post({ param: { fqdn }, json: { hostgroup } }).catch(() => null);
      if (response?.ok) setAdded((groups) => [...groups, hostgroup]);
      else failed.push(hostgroup);
    }
    setBusy(false);
    if (failed.length === 0) {
      setAdding(null);
      return done();
    }
    setAdding(failed);
    setFailure(t().notAddedTo({ groups: failed.join(", ") }));
  };
  const closeAdding = () => {
    setAdding(null);
    if (added().length > 0) done();
  };

  // the search opens over the list's head line on its symbol or "/", and searches on Enter
  const [searching, setSearching] = createSignal(props.search !== "");
  const openSearch = () => {
    setSearching(true);
    queueMicrotask(() => document.querySelector<HTMLInputElement>(".ih-srch input")?.focus());
  };
  onMount(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      event.preventDefault();
      openSearch();
    };
    document.addEventListener("keydown", onKey);
    onCleanup(() => document.removeEventListener("keydown", onKey));
  });

  // ── Parts ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const place = (host: IpaHost) => [host.locality, host.location].filter(Boolean).join(" · ");
  const system = (host: IpaHost) => [host.osVersion, host.platform].filter(Boolean).join(" · ");
  const keyless = (host: IpaHost) => host.sshFingerprints.length === 0;
  const keyTypes = (host: IpaHost) =>
    [...new Set(host.sshFingerprints.map((fingerprint) => keyType(readFingerprint(fingerprint).type)).filter(Boolean))].join(", ") || "–";
  const matches = (host: IpaHost) => (props.filter === "nokey" ? keyless(host) : true);
  const emptyMirror = () => props.figures.hostsTotal === 0 && props.groups.length === 0 && !props.search && !props.filter;

  /** The cron of the schedule in words where it is a common one, else as it stands. */
  const scheduleWords = () => {
    const cron = props.cron?.trim() ?? "";
    const minutes = /^\*\/(\d+) \* \* \* \*$/.exec(cron);
    if (minutes) return t().everyMinutes({ count: Number(minutes[1]) });
    if (cron === "* * * * *") return t().everyMinutes({ count: 1 });
    if (/^\d+ \* \* \* \*$/.test(cron)) return t().everyHour;
    return cron || "–";
  };

  const sign = (icon: string, title?: string) => (
    <span class="ih-os" title={title}>
      <Icon name={icon} />
    </span>
  );
  const hostName = (fqdn: string) => {
    const [short, domain] = splitName(fqdn);
    return (
      <>
        <b>{short}</b>
        <em>{domain}</em>
      </>
    );
  };
  const keyCell = (host: IpaHost) =>
    keyless(host) ? <span class="ih-state ih-warn">{t().noKey}</span> : <span class="ih-mono ih-quiet">{keyTypes(host)}</span>;
  const macCell = (host: IpaHost) =>
    host.macAddress.length > 0 ? (
      <>
        <span class="ih-mono">{host.macAddress[0]}</span>
        <Show when={host.macAddress.length > 1}>
          {" "}
          <span class="ih-muted">+{number(host.macAddress.length - 1)}</span>
        </Show>
      </>
    ) : (
      <span class="ih-muted">–</span>
    );
  const dash = (text: string | null | undefined) => text || <span class="ih-muted">–</span>;

  /** One host as a row: its name, what it is for, its place, system, MAC address and key. */
  const hostRow = (host: IpaHost) => (
    <a class="ih-grid ih-hr" href={href({ host: host.fqdn, group: null })} data-sel={props.host?.fqdn === host.fqdn ? "" : undefined}>
      <span class="ih-h">
        {sign(osIcon(host.osVersion), host.osVersion ?? t().unknown)}
        <span class="ih-t">
          <span class="ih-l1">{hostName(host.fqdn)}</span>
          <span class="ih-ph2">
            {[place(host), host.osVersion].filter(Boolean).join(" · ")}
            <Show when={keyless(host)}>
              {place(host) || host.osVersion ? " · " : ""}
              <span class="ih-warn-ink">{t().noKey}</span>
            </Show>
          </span>
        </span>
      </span>
      <span class="ih-c2 ih-c-desc">{dash(host.description)}</span>
      <span class="ih-c3 ih-c-place">{dash(place(host))}</span>
      <span class="ih-c3 ih-c-sys">{dash(system(host))}</span>
      <span class="ih-c-mac">{macCell(host)}</span>
      <span class="ih-c-key">{keyCell(host)}</span>
    </a>
  );

  /** A group's head: its sign, name, number of hosts, what it is, what it contains, and its hosts without a key. */
  const groupHead = (
    group: { cn: string | null; description: string | null; hostgroups: string[] },
    hosts: IpaHost[],
    first: boolean,
  ) => {
    const missing = hosts.filter(keyless).length;
    const parts = (
      <>
        <span class="ih-gs" data-warn={group.cn === null ? "" : undefined}>
          <Icon name={group.cn === null ? "stack-pop" : "stack-2"} />
        </span>
        <span class="ih-nm">{group.cn ?? t().withoutGroup}</span>
        <span class="ih-c">{number(hosts.length)}</span>
        <Show when={group.description}>
          <span class="ih-d">{group.description}</span>
        </Show>
        <Show when={group.hostgroups.length > 0}>
          <span class="ih-nest">
            <Icon name="corner-down-right" />
            {t().contains({ what: group.hostgroups.join(", ") })}
          </span>
        </Show>
        <span class="ih-end">
          <Show when={missing > 0 && props.filter !== "nokey"}>
            <span class="ih-state ih-warn ih-flag">{t().keylessCount({ count: number(missing) })}</span>
          </Show>
          <Show when={group.cn !== null}>
            <span class="ih-go">
              <Icon name="chevron-right" />
            </span>
          </Show>
        </span>
      </>
    );
    return group.cn === null ? (
      <div class="ih-gh" data-first={first ? "" : undefined} data-static="">
        {parts}
      </div>
    ) : (
      <a class="ih-gh" href={href({ group: group.cn })} data-first={first ? "" : undefined} data-sel={openGroup() === group.cn ? "" : undefined}>
        {parts}
      </a>
    );
  };

  /** The sections of the list in their order: the hosts without a group first, then every group with its hosts. */
  const sections = () => {
    const out: { group: { cn: string | null; description: string | null; hostgroups: string[] }; hosts: IpaHost[] }[] = [];
    const ungrouped = [...props.ungrouped].sort(byName).filter(matches);
    if (ungrouped.length > 0) out.push({ group: { cn: null, description: t().withoutGroupText, hostgroups: [] }, hosts: ungrouped });
    if (props.filter !== "ungrouped")
      for (const group of [...props.groups].sort((a, b) => a.cn.localeCompare(b.cn))) {
        const hosts = [...group.hostDetails].sort(byName).filter(matches);
        if (hosts.length > 0) out.push({ group, hosts });
      }
    return out;
  };
  /** Groups without a host: one quiet closing line, each name opens its group (to delete it, say). */
  const emptyGroups = () =>
    props.filter
      ? []
      : props.groups
          .filter((group) => group.hostDetails.length === 0)
          .map((group) => group.cn)
          .sort((a, b) => a.localeCompare(b));
  /** Every host the list shows once, by name: the flat list and the count of a filtered view. */
  const shownHosts = () => {
    const seen = new Map<string, IpaHost>();
    for (const section of sections()) for (const host of section.hosts) seen.set(host.fqdn, host);
    return [...seen.values()].sort(byName);
  };

  const band = () => {
    const f = props.figures;
    const syncLine = () => (
      <div>
        <div class="ih-s1">
          <Show
            when={syncing()}
            fallback={
              <span class={f.overdue ? "ih-state ih-bad" : "ih-state"}>
                {f.overdue ? t().syncOverdue : f.lastSyncedAt ? t().syncedWhen({ when: when(f.lastSyncedAt) }) : t().notSyncedYet}
              </span>
            }
          >
            <span class="ih-state ih-run">{t().syncStarted}</span>
          </Show>
        </div>
        <div class="ih-s2">
          {t().scheduleLabel}{" "}
          <button type="button" class="ih-link" onClick={() => void openSchedule()}>
            {scheduleWords()}
          </button>
        </div>
      </div>
    );
    return (
      <section class="ih-band" aria-label={t().mirror}>
        <div class="ih-top">
          <div class="ih-fig">
            <div class="ih-n">
              <b>{number(f.hostsTotal)}</b>
              <span>{t().fromFreeIpa}</span>
            </div>
            <div class="ih-m">{t().inGroups({ count: number(f.groupsAll) })}</div>
          </div>
          <div class="ih-sync">
            {syncLine()}
            <div class="ih-acts">
              <Show
                when={syncing()}
                fallback={
                  <Show when={!f.overdue}>
                    <Button icon="refresh" onClick={() => void sync()}>
                      {t().syncNow}
                    </Button>
                  </Show>
                }
              >
                <Button icon="file-text" href={LOGS}>
                  {t().logs}
                </Button>
              </Show>
            </div>
          </div>
        </div>
        <Show when={f.overdue && f.lastSyncedAt}>
          {(last) => (
            <div class="ih-alert">
              <Icon name="alert-circle" />
              <div>
                {t().overdueTitle({ when: when(last()) })}
                <span class="ih-sub">{t().overdueText({ when: when(last()) })}</span>
              </div>
              <div class="ih-acts">
                <Button icon="file-text" href={LOGS}>
                  {t().logs}
                </Button>
                <Button icon="refresh" onClick={() => void sync()}>
                  {t().syncAgain}
                </Button>
              </div>
            </div>
          )}
        </Show>
        <Show when={f.ungroupedAll > 0 || f.withoutKeys > 0}>
          <ul class="ih-ex" aria-label={t().exceptions}>
            <Show when={f.ungroupedAll > 0}>
              <li>
                <a class="ih-exr" href={href({ filter: "ungrouped", group: null, host: null })}>
                  <span class="ih-state ih-warn" />
                  <b>{f.ungroupedAll === 1 ? t().ungroupedHostCount : t().ungroupedHostsCount({ count: number(f.ungroupedAll) })}</b>
                  <Show when={f.firstUngrouped}>
                    {(first) => (
                      <span class="ih-who">
                        {f.ungroupedAll > 1 ? t().nameAndMore({ name: first(), count: number(f.ungroupedAll - 1) }) : first()}
                      </span>
                    )}
                  </Show>
                  <span class="ih-go">
                    <Icon name="chevron-right" />
                  </span>
                </a>
              </li>
            </Show>
            <Show when={f.withoutKeys > 0}>
              <li>
                <a class="ih-exr" href={href({ filter: "nokey", group: null, host: null })}>
                  <span class="ih-state ih-warn" />
                  <b>{t().withoutKeyCount({ count: number(f.withoutKeys) })}</b>
                  <Show when={f.firstWithoutKeys}>
                    {(first) => (
                      <span class="ih-who">
                        {f.withoutKeys > 1 ? t().nameAndMore({ name: first(), count: number(f.withoutKeys - 1) }) : first()}
                      </span>
                    )}
                  </Show>
                  <span class="ih-go">
                    <Icon name="chevron-right" />
                  </span>
                </a>
              </li>
            </Show>
          </ul>
        </Show>
      </section>
    );
  };

  const filterName = (filter: HostsFilter) => (filter === "ungrouped" ? t().filterUngrouped : t().filterNoKey);
  const toolbar = () => (
    <div class="ih-tool" data-filtered={props.filter || props.search ? "" : undefined}>
      <Show when={props.filter}>
        {(filter) => (
          <span class="ih-fchip">
            <Icon name={filter() === "ungrouped" ? "stack-pop" : "key-off"} />
            {filterName(filter())}
            <a class="ih-x" href={href({ filter: null })} aria-label={t().removeFilter({ name: filterName(filter()) })}>
              <Icon name="x" />
            </a>
          </span>
        )}
      </Show>
      <Menu
        variant="ghost"
        icon="plus"
        label={t().addFilter}
        items={(["ungrouped", "nokey"] as const).map((filter) => ({
          label: filterName(filter),
          icon: filter === "ungrouped" ? "stack-pop" : "key-off",
          checked: props.filter === filter,
          href: href({ filter: props.filter === filter ? null : filter, group: null, host: null }),
        }))}
      >
        {t().filter}
      </Menu>
      <Menu
        variant="ghost"
        icon="arrows-sort"
        label={t().grouping({ name: props.grouping === "none" ? t().noGrouping : t().byGroup })}
        items={[
          { label: t().byGroup, checked: props.grouping === "group", href: href({ grouping: "group" }) },
          { label: t().noGrouping, checked: props.grouping === "none", href: href({ grouping: "none" }) },
        ]}
      >
        {props.grouping === "none" ? t().noGrouping : t().byGroup}
      </Menu>
      <span class="ih-end">
        <Show when={props.filter || props.search}>
          <span class="ih-cnt">{t().shownOfHosts({ shown: number(shownHosts().length), total: number(props.figures.hostsTotal) })}</span>
          <Button variant="ghost" href={href({ filter: null, search: "", group: null, host: null })}>
            {t().reset}
          </Button>
        </Show>
        <Show
          when={searching()}
          fallback={<Button variant="ghost" icon="search" label={`${t().searchHosts} (/)`} onClick={openSearch} />}
        >
          <span class="ih-srch">
            <Input
              type="search"
              icon="search"
              label={t().searchHosts}
              placeholder={t().searchHosts}
              value={props.search}
              onKeyDown={(event) => {
                if (event.isComposing) return;
                const input = event.currentTarget as HTMLInputElement;
                if (event.key === "Enter") location.assign(href({ search: input.value.trim(), group: null, host: null }));
                if (event.key === "Escape") {
                  if (props.search) location.assign(href({ search: "", group: null, host: null }));
                  else setSearching(false);
                }
              }}
            />
          </span>
        </Show>
        <Show when={!emptyMirror()}>
          <span class="ih-primary">
            <Button variant="primary" icon="plus" floats onClick={newGroup}>
              {t().newGroup}
            </Button>
          </span>
        </Show>
      </span>
    </div>
  );

  const head = () => (
    <div class="ih-grid ih-ch" aria-hidden="true">
      <span>{t().host}</span>
      <span class="ih-c-desc">{t().description}</span>
      <span class="ih-c-place">{t().place}</span>
      <span class="ih-c-sys">{t().system}</span>
      <span class="ih-c-mac">{t().macColumn}</span>
      <span class="ih-c-key">{t().ssh}</span>
    </div>
  );

  const list = () => (
    <nav class="ih-lst" aria-label={t().hostsByGroup}>
      {head()}
      <Show
        when={props.grouping === "group"}
        fallback={
          <Show when={shownHosts().length > 0} fallback={<p class="ih-none">{t().noMatch}</p>}>
            <For each={shownHosts()}>{(host) => hostRow(host)}</For>
          </Show>
        }
      >
        <Show when={sections().length > 0} fallback={<p class="ih-none">{t().noMatch}</p>}>
          <For each={sections()}>
            {(section, index) => (
              <>
                {groupHead(section.group, section.hosts, index() === 0)}
                <For each={section.hosts}>{(host) => hostRow(host)}</For>
              </>
            )}
          </For>
        </Show>
        <Show when={emptyGroups().length > 0}>
          <div class="ih-eg">
            <Icon name="stack-2" />
            <span>{t().emptyGroups({ count: emptyGroups().length })}</span>
            <For each={emptyGroups()}>
              {(cn, index) => (
                <>
                  <Show when={index() > 0}>
                    <span class="ih-sep">·</span>
                  </Show>
                  <a href={href({ group: cn })}>{cn}</a>
                </>
              )}
            </For>
          </div>
        </Show>
      </Show>
      <Show when={props.paging.pages > 1}>
        <div class="ih-pages">
          <span>{`${number(props.paging.page)} / ${number(props.paging.pages)}`}</span>
          <Button
            variant="ghost"
            icon="chevron-left"
            href={href({ page: props.paging.page - 1 })}
            disabled={props.paging.page <= 1}
            label={t().previous}
          />
          <Button
            variant="ghost"
            icon="chevron-right"
            href={href({ page: props.paging.page + 1 })}
            disabled={props.paging.page >= props.paging.pages}
            label={t().next}
          />
        </div>
      </Show>
      <div class="ih-tail" />
    </nav>
  );

  const empty = () => (
    <div class="ih-empty">
      <span class="ih-ic">
        <Icon name="server" />
      </span>
      <div>
        <h2>{t().emptyTitle}</h2>
        <p class="ih-t2">{t().emptyText({ schedule: scheduleWords() })}</p>
        <div class="ih-acts">
          <Button variant="primary" icon="refresh" onClick={() => void sync()}>
            {t().syncNow}
          </Button>
          <Button variant="ghost" onClick={() => void openSchedule()}>
            {t().changeSchedule}
          </Button>
        </div>
      </div>
    </div>
  );

  /** The head of an open record: its sign, name, line and deeds, its three figures and its one problem. */
  const recordHead = (record: {
    icon: string;
    group?: boolean;
    name: JSX.Element;
    copy?: string;
    meta: string;
    deeds: JSX.Element;
    figures: { label: string; value: number; warn?: boolean }[];
    problem?: { title: string; text: string };
  }) => (
    <div class="ih-bhead">
      <div class="ih-top">
        <span class="ih-sg" data-group={record.group ? "" : undefined}>
          <Icon name={record.icon} />
        </span>
        <div class="ih-who">
          <h1>
            <span class="ih-t">{record.name}</span>
            <Show when={record.copy}>{(value) => <CopyName value={value()} label={t().copyName} />}</Show>
          </h1>
          <div class="ih-meta">{record.meta}</div>
        </div>
        <div class="ih-acts">{record.deeds}</div>
      </div>
      <dl class="ih-bfig">
        <For each={record.figures}>
          {(figure) => (
            <div>
              <dt>{figure.label}</dt>
              <dd data-warn={figure.warn ? "" : undefined}>{number(figure.value)}</dd>
            </div>
          )}
        </For>
      </dl>
      <Show when={record.problem}>
        {(problem) => (
          <div class="ih-prob">
            <Icon name="key-off" />
            <div>
              {problem().title}
              <span>{problem().text}</span>
            </div>
          </div>
        )}
      </Show>
    </div>
  );

  const hostRecord = (host: IpaHost) => {
    // back to the group this host was opened from
    const back = openGroup() ? href({ group: openGroup(), host: null, hostsPage: props.group?.paging.page }) : href({ host: null });
    return (
      <Pane detail label={host.fqdn} back={{ label: openGroup() ?? t().hosts, href: back }}>
        <Canvas label={host.fqdn}>
          <section class="ih ih-det" style={{ "--ih-app": props.accent }}>
            {recordHead({
              icon: osIcon(host.osVersion),
              name: hostName(host.fqdn),
              copy: host.fqdn,
              meta: [host.description, place(host), system(host)].filter(Boolean).join(" · "),
              deeds: (
                <>
                  <Button icon="pencil" onClick={() => editHost(host)}>
                    {t().edit}
                  </Button>
                  <Menu
                    label={t().moreActionsFor({ name: host.fqdn })}
                    items={[{ label: t().deleteHost, icon: "trash", danger: true, onClick: () => void deleteHost(host) }]}
                  />
                  <span class="ih-close">
                    <Button variant="ghost" icon="x" label={t().close} href={back} />
                  </span>
                </>
              ),
              figures: [
                { label: t().memberOf, value: host.memberofHostgroup.length },
                { label: t().macAddressesLabel, value: host.macAddress.length },
                { label: t().sshKeys, value: host.sshFingerprints.length, warn: keyless(host) },
              ],
              problem: keyless(host) ? { title: t().noKeyTitle, text: t().noKeyText } : undefined,
            })}
            <div class="ih-dbody">
              <div class="ih-sec">
                <div class="ih-sh">
                  <h2>{t().details}</h2>
                </div>
                <dl class="ih-facts">
                  <dt>{t().description}</dt>
                  <dd data-none={host.description ? undefined : ""}>{host.description ?? t().none}</dd>
                  <dt>{t().locality}</dt>
                  <dd data-none={host.locality ? undefined : ""}>{host.locality ?? t().none}</dd>
                  <dt>{t().location}</dt>
                  <dd data-none={host.location ? undefined : ""}>{host.location ?? t().none}</dd>
                  <dt>{t().system}</dt>
                  <dd data-none={host.osVersion ? undefined : ""}>{host.osVersion ?? t().unknown}</dd>
                  <dt>{t().platform}</dt>
                  <dd class="ih-mono">{host.platform ?? "–"}</dd>
                </dl>
              </div>
              <div class="ih-sec" data-right="">
                <div class="ih-sh">
                  <h2>{t().memberOf}</h2>
                  <span class="ih-c">{number(host.memberofHostgroup.length)}</span>
                  <span class="ih-end">
                    <Button variant="ghost" icon="plus" onClick={() => (setFailure(null), setAdding([]))}>
                      {t().addToGroup}
                    </Button>
                  </span>
                </div>
                <Show when={host.memberofHostgroup.length > 0} fallback={<p class="ih-note">{t().noGroupYet}</p>}>
                  <For each={host.memberofHostgroup}>
                    {(cn) => (
                      <div class="ih-vrow">
                        <span class="ih-gs" data-sm="">
                          <Icon name="stack-2" />
                        </span>
                        <a class="ih-b" href={href({ group: cn })}>
                          <b>{cn}</b>
                          <Show when={props.groups.find((group) => group.cn === cn)?.description}>
                            {(description) => <em> · {description()}</em>}
                          </Show>
                        </a>
                        <span class="ih-x">
                          <Button variant="ghost" icon="minus" onClick={() => void removeFromGroup(host.fqdn, cn)}>
                            {t().remove}
                          </Button>
                        </span>
                      </div>
                    )}
                  </For>
                </Show>
              </div>
              <div class="ih-sec">
                <div class="ih-sh">
                  <h2>{t().macAddressesLabel}</h2>
                  <span class="ih-c">{number(host.macAddress.length)}</span>
                </div>
                <Show when={host.macAddress.length > 0} fallback={<p class="ih-note">{t().noMacYet}</p>}>
                  <For each={host.macAddress}>
                    {(mac) => (
                      <div class="ih-vrow">
                        <span class="ih-b ih-mono">{mac}</span>
                        <CopyName value={mac} label={t().copyValue({ value: mac })} />
                      </div>
                    )}
                  </For>
                </Show>
              </div>
              <Show when={host.sshFingerprints.length > 0}>
                <div class="ih-sec">
                  <div class="ih-sh">
                    <h2>{t().sshKeys}</h2>
                    <span class="ih-c">{number(host.sshFingerprints.length)}</span>
                  </div>
                  <For each={host.sshFingerprints}>
                    {(fingerprint) => {
                      const key = readFingerprint(fingerprint);
                      return (
                        <div class="ih-vrow" data-key="">
                          <span class="ih-r ih-mono">{keyType(key.type) ?? t().sshKey}</span>
                          <span class="ih-b">
                            <span class="ih-mono">{key.hash}</span>
                            <Show when={key.comment}>
                              <span class="ih-cmt">{key.comment}</span>
                            </Show>
                          </span>
                          <CopyName value={key.hash} label={t().copyValue({ value: key.type ?? t().sshKey })} />
                        </div>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </div>
            <div class="ih-srcline">
              <Icon name="arrows-exchange" />
              {props.figures.lastSyncedAt ? t().mirrored({ when: when(props.figures.lastSyncedAt) }) : t().mirroredNever}
            </div>
          </section>
        </Canvas>
        <Dialog
          title={t().addToGroup}
          open={adding() !== null}
          onOpenChange={(open) => !open && closeAdding()}
          foot={
            <>
              <Button onClick={closeAdding}>{t().cancel}</Button>
              <Button
                variant="primary"
                icon="folder-plus"
                busy={busy()}
                disabled={(adding() ?? []).length === 0}
                onClick={() => void addToGroups(host.fqdn)}
              >
                {t().add}
              </Button>
            </>
          }
        >
          <Show when={failure()}>{(text) => <Notice tone="bad">{text()}</Notice>}</Show>
          <Lookup
            label={t().searchGroups}
            value={adding() ?? []}
            onChange={setAdding}
            load={loadGroups(() => [...host.memberofHostgroup, ...added()])}
            minChars={1}
          />
        </Dialog>
        <Dialog
          title={t().editNamed({ name: host.fqdn })}
          open={hostDraft() !== null}
          onOpenChange={(open) => !open && setHostDraft(null)}
          foot={
            <>
              <Button onClick={() => setHostDraft(null)}>{t().cancel}</Button>
              <Button variant="primary" icon="check" busy={busy()} onClick={() => void saveHost(host.fqdn)}>
                {t().save}
              </Button>
            </>
          }
        >
          <Show when={failure()}>{(text) => <Notice tone="bad">{text()}</Notice>}</Show>
          <Field label={t().description}>
            <Input
              value={hostDraft()?.description ?? ""}
              placeholder={t().optionalDescription}
              onInput={(value) => setHostDraft((draft) => draft && { ...draft, description: value })}
            />
          </Field>
          <Field label={t().locality}>
            <Input
              value={hostDraft()?.locality ?? ""}
              placeholder={t().localityPlaceholder}
              onInput={(value) => setHostDraft((draft) => draft && { ...draft, locality: value })}
            />
          </Field>
          <Field label={t().location}>
            <Input
              value={hostDraft()?.location ?? ""}
              placeholder={t().locationPlaceholder}
              onInput={(value) => setHostDraft((draft) => draft && { ...draft, location: value })}
            />
          </Field>
          <Index each={hostDraft()?.macs ?? []}>
            {(mac, index) => (
              <Field label={t().macAddress({ number: index + 1 })} error={macErrors()[index] || undefined}>
                <Input
                  value={mac()}
                  placeholder="AA:BB:CC:DD:EE:FF"
                  onInput={(value) =>
                    setHostDraft((draft) => draft && { ...draft, macs: draft.macs.map((entry, at) => (at === index ? value : entry)) })
                  }
                  end={
                    <Button
                      variant="ghost"
                      icon="trash"
                      label={t().removeMac({ number: index + 1 })}
                      onClick={() => setHostDraft((draft) => draft && { ...draft, macs: draft.macs.filter((_, at) => at !== index) })}
                    />
                  }
                />
              </Field>
            )}
          </Index>
          <Text type="meta" muted>
            {(hostDraft()?.macs.length ?? 0) === 0 ? t().noMac : t().macHint}
          </Text>
          <Button icon="plus" onClick={() => setHostDraft((draft) => draft && { ...draft, macs: [...draft.macs, ""] })}>
            {t().addMac}
          </Button>
        </Dialog>
      </Pane>
    );
  };

  const groupRecord = (group: Group & { hostTotal: number }, paging: { page: number; pages: number }) => {
    const hosts = [...group.hostDetails].sort(byName);
    const back = href({ group: null });
    return (
      <Pane detail label={group.cn} back={{ label: t().hosts, href: back }}>
        <Canvas label={group.cn}>
          <section class="ih ih-det" style={{ "--ih-app": props.accent }}>
            {recordHead({
              icon: "stack-2",
              group: true,
              name: group.cn,
              meta: group.description ?? t().noDescription,
              deeds: (
                <>
                  <Button
                    icon="pencil"
                    onClick={() => (setFailure(null), setGroupDraft({ cn: group.cn, name: group.cn, description: group.description ?? "" }))}
                  >
                    {t().edit}
                  </Button>
                  <Menu
                    label={t().moreActionsFor({ name: group.cn })}
                    items={[{ label: t().deleteGroup, icon: "trash", danger: true, onClick: () => void deleteGroup(group.cn) }]}
                  />
                  <span class="ih-close">
                    <Button variant="ghost" icon="x" label={t().close} href={back} />
                  </span>
                </>
              ),
              figures: [
                { label: t().hosts, value: group.hostTotal },
                { label: t().nested, value: group.hostgroups.length },
                { label: t().filterNoKey, value: hosts.filter(keyless).length, warn: hosts.some(keyless) },
              ],
            })}
            <div class="ih-dbody">
              <div class="ih-sec">
                <div class="ih-sh">
                  <h2>{t().hosts}</h2>
                  <span class="ih-c">{number(group.hostTotal)}</span>
                </div>
                <Show when={hosts.length > 0} fallback={<p class="ih-note">{t().noHostsInGroup}</p>}>
                  <For each={hosts}>
                    {(host) => (
                      <a class="ih-vrow" href={href({ group: group.cn, host: host.fqdn, hostsPage: paging.page })}>
                        {sign(osIcon(host.osVersion), host.osVersion ?? t().unknown)}
                        <span class="ih-b">{hostName(host.fqdn)}</span>
                        <span class="ih-r ih-pl">{place(host)}</span>
                        <span class="ih-k">{keyCell(host)}</span>
                      </a>
                    )}
                  </For>
                </Show>
                <Show when={paging.pages > 1}>
                  <div class="ih-pages">
                    <span>{`${number(paging.page)} / ${number(paging.pages)}`}</span>
                    <Button
                      variant="ghost"
                      icon="chevron-left"
                      href={href({ group: group.cn, hostsPage: paging.page - 1 })}
                      disabled={paging.page <= 1}
                      label={t().previous}
                    />
                    <Button
                      variant="ghost"
                      icon="chevron-right"
                      href={href({ group: group.cn, hostsPage: paging.page + 1 })}
                      disabled={paging.page >= paging.pages}
                      label={t().next}
                    />
                  </div>
                </Show>
                <p class="ih-note">{t().addHostNote}</p>
              </div>
              <div class="ih-sec" data-right="">
                <div class="ih-sh">
                  <h2>{t().nested}</h2>
                  <span class="ih-c">{number(group.hostgroups.length)}</span>
                </div>
                <For each={group.hostgroups}>
                  {(sub) => {
                    const found = props.groups.find((candidate) => candidate.cn === sub);
                    return (
                      <a class="ih-vrow" href={href({ group: sub })}>
                        <span class="ih-gs" data-sm="">
                          <Icon name="stack-2" />
                        </span>
                        <span class="ih-b">
                          <b>{sub}</b>
                          <Show when={found?.description}>{(description) => <em> · {description()}</em>}</Show>
                        </span>
                        <Show when={found}>{(match) => <span class="ih-r">{t().hostCount({ count: match().hostDetails.length })}</span>}</Show>
                      </a>
                    );
                  }}
                </For>
                <p class="ih-note">{t().nestedNote({ cn: group.cn })}</p>
              </div>
            </div>
          </section>
        </Canvas>
      </Pane>
    );
  };

  const missing = (text: string) => (
    <Pane detail label={text} back={{ label: t().hosts, href: href({ group: null, host: null }) }}>
      <Notice tone="warn">{text}</Notice>
    </Pane>
  );

  return (
    <AdminWorkspace
      nav={props.nav}
      // the table keeps the whole width while nothing is open; a record opens beside it
      detail={props.group || props.host ? 400 : undefined}
      // the list floats "Hostgruppe" on the phone; an empty mirror's way on is its sync, in its empty state. With a
      // group or host open there is none: on the phone the record is a page of its own
      primary={emptyMirror() || props.group || props.host ? undefined : { label: t().hostgroupShort, icon: "plus", onClick: newGroup }}
    >
      <Pane.Split>
        <Pane label={t().hosts} scrollKey="ipa-hosts" width={props.group || props.host ? { min: 360, default: 560 } : undefined}>
          <Canvas label={t().hosts}>
            <div class="ih" data-open={props.group || props.host ? "" : undefined} style={{ "--ih-app": props.accent }}>
              <Show when={!emptyMirror()} fallback={empty()}>
                {band()}
                {toolbar()}
                {list()}
              </Show>
            </div>
          </Canvas>
        </Pane>
        <Show when={props.host}>
          {(open) => (
            <Show when={open().found} fallback={missing(t().hostNotFound)}>
              {(host) => hostRecord(host())}
            </Show>
          )}
        </Show>
        <Show when={!props.host && props.group}>
          {(open) => (
            <Show when={open().found} fallback={missing(t().groupNotFound)}>
              {(group) => groupRecord(group(), open().paging)}
            </Show>
          )}
        </Show>
      </Pane.Split>
      <Dialog
        title={groupDraft()?.cn ? t().editNamed({ name: groupDraft()?.cn ?? "" }) : t().newGroup}
        open={groupDraft() !== null}
        onOpenChange={(open) => !open && setGroupDraft(null)}
        foot={
          <>
            <Button onClick={() => setGroupDraft(null)}>{t().cancel}</Button>
            <Button variant="primary" icon="check" busy={busy()} onClick={() => void saveGroup()}>
              {groupDraft()?.cn ? t().save : t().create}
            </Button>
          </>
        }
      >
        <Show when={failure()}>{(text) => <Notice tone="bad">{text()}</Notice>}</Show>
        <Show when={groupDraft()?.cn === null}>
          <Field label={t().name}>
            <Input
              value={groupDraft()?.name ?? ""}
              placeholder={t().groupNamePlaceholder}
              onInput={(value) => setGroupDraft((draft) => draft && { ...draft, name: value })}
            />
          </Field>
        </Show>
        <Field label={t().description}>
          <Input
            multiline
            value={groupDraft()?.description ?? ""}
            placeholder={t().optionalDescription}
            onInput={(value) => setGroupDraft((draft) => draft && { ...draft, description: value })}
          />
        </Field>
      </Dialog>
      <Dialog
        title={t().syncSettings}
        open={schedule() !== null}
        onOpenChange={(open) => !open && setSchedule(null)}
        foot={
          <>
            <Button onClick={() => setSchedule(null)}>{t().cancel}</Button>
            <Button variant="primary" icon="check" busy={busy()} disabled={!schedule()?.loaded} onClick={() => void saveSchedule()}>
              {t().save}
            </Button>
          </>
        }
      >
        <Show when={failure()}>{(text) => <Notice tone="bad">{text()}</Notice>}</Show>
        <Field label={t().syncSchedule} hint={t().syncScheduleDescription({ timezone: schedule()?.timezone ?? "" })}>
          <Input
            value={schedule()?.cron ?? ""}
            placeholder="*/5 * * * *"
            onInput={(cron) => setSchedule((value) => value && { ...value, cron })}
          />
        </Field>
      </Dialog>
    </AdminWorkspace>
  );
}
