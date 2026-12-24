import { formatRelative } from "@k2b/cloud/shared";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Canvas,
  confirm,
  Dialog,
  Empty,
  Failed,
  Field,
  Illustration,
  Input,
  Menu,
  type NavProps,
  Notice,
  Pane,
  RecordHead,
  Select,
  Text,
  useToast,
} from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { createEffect, createSignal, Index, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { DIRECTORY_ACCEPTED, type IpaHost, normalizeMacAddress } from "@/contracts";
import { hostMessages } from "../messages";
import {
  Band,
  type Group,
  GroupBody,
  HostBody,
  HostList,
  type HostsFilter,
  keyless,
  osIcon,
  Port,
  type PortContext,
  place,
  type Section,
  Toolbar,
} from "./hosts.port";

export type { HostsFilter };
/** How the list stands: under their host groups, or one flat list by name. */
export type HostsGrouping = "group" | "none";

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

const byName = (a: IpaHost, b: IpaHost) => a.fqdn.localeCompare(b.fqdn);
/** Whether a refused change still reached FreeIPA, read from the error's stable code. */
const directoryAccepted = async (response: { json: () => Promise<unknown> }): Promise<boolean> => {
  const body: unknown = await response.json().catch(() => null);
  return typeof body === "object" && body !== null && "code" in body && body.code === DIRECTORY_ACCEPTED;
};
const system = (host: IpaHost) => [host.osVersion, host.platform].filter(Boolean).join(" · ");

/**
 * Hosts on v2, ported from the approved mockup cloud-dev/ipa-hosts-v2 v9 (`hosts.port.tsx`, `styles/hosts.port.css`):
 * the mirror's size with its last sync and what needs a hand, then every host under its host group in one dense table;
 * a host or a group opens beside it with a tinted head. Everything comes with the first HTML; the address holds the
 * filter, the grouping, the search, the page and what is open.
 */
export default function HostsScreen(props: HostsScreenProps) {
  const locale = useLocale();
  const t = () => hostMessages.resolve([locale()]).t;
  const toast = useToast();
  const number = (value: number) => value.toLocaleString(locale());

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
  const ctx = (): PortContext => ({
    t: t(),
    number,
    when: (iso) => formatRelative(iso, { locale: locale() }),
    hostHref: (fqdn) => href({ host: fqdn, group: null }),
    groupHref: (cn) => href({ group: cn }),
    filterHref: (filter) => href({ filter, group: null, host: null }),
    filter: props.filter,
    selectedHost: props.host?.fqdn ?? null,
    selectedGroup: openGroup(),
  });

  // ── Deeds ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const [failure, setFailure] = createSignal<string | null>(null);
  // the next picture shows what the deed did; a toast before the page is replaced would never be seen
  const done = async (next?: string) => {
    if (next) await swapPage(next, { replace: true });
    else await refreshCurrentPath();
  };
  const createDeed = (deed: (signal: AbortSignal) => Promise<{ ok: boolean }>) => {
    // Menu deeds have no mounted Button; their mutation owns the existing retry toast.
    const action = mutation.create({
      mutation: async (next: string | undefined, { abortSignal }) => {
        const response = await deed(abortSignal);
        if (!response.ok) throw new Error(t().notDone);
        return done(next);
      },
      onError: (_error, _context, call) => toast(t().notDone, { status: "bad", retry: () => void call.retry() }),
    });
    return action;
  };
  const deeds = new Map<string, ReturnType<typeof createDeed>>();
  const run = (id: string, deed: (signal: AbortSignal) => Promise<{ ok: boolean }>, next?: string) => {
    let action = deeds.get(id);
    if (!action) {
      action = createDeed(deed);
      deeds.set(id, action);
    }
    return action.mutate(next);
  };

  // This is the accepted background job, not the HTTP request in flight.
  const [syncAccepted, setSyncAccepted] = createSignal(false);
  const sync = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const response = await apiClient.sync.$post(undefined, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(t().notDone);
      setSyncAccepted(true);
      toast(t().syncRunning, { status: "ok" });
    },
  });

  // the sync schedule: read when its dialog opens
  const [schedule, setSchedule] = createSignal<{ cron: string; timezone: string; loaded: boolean } | null>(null);
  const [scheduleOpen, setScheduleOpen] = createSignal(false);
  const [scheduleRequest, setScheduleRequest] = createSignal(0);
  const scheduleRead = query.create({
    source: scheduleRequest,
    enabled: scheduleOpen,
    load: async (_request, { abortSignal }) => {
      const response = await apiClient.settings["sync-cron"].$get(undefined, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(t().scheduleLoadFailed);
      return response.json();
    },
  });
  createEffect(() => {
    const value = scheduleRead.data();
    if (value) setSchedule({ ...value, loaded: true });
  });
  const openSchedule = () => {
    setFailure(null);
    setSchedule(null);
    setScheduleRequest((request) => request + 1);
    setScheduleOpen(true);
  };
  const saveSchedule = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const value = schedule();
      if (!value?.loaded || !value.cron.trim()) return;
      const response = await apiClient.settings["sync-cron"]
        .$put({ json: { cron: value.cron.trim() } }, { init: { signal: abortSignal } })
        .catch(() => null);
      if (!response?.ok) throw new Error(t().failedSaveSchedule);
      setSchedule(null);
      return done();
    },
    onError: (error) => setFailure(error.message),
  });

  // a host group: new or edited, name and description
  const [groupDraft, setGroupDraft] = createSignal<{ cn: string | null; name: string; description: string } | null>(null);
  const newGroup = () => (setFailure(null), setGroupDraft({ cn: null, name: "", description: "" }));
  const saveGroup = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const draft = groupDraft();
      if (!draft) return;
      if (draft.cn === null && !draft.name.trim()) return setFailure(t().failedCreateGroup);
      const response = await (draft.cn === null
        ? apiClient.hostgroups.$post(
            { json: { name: draft.name.trim(), description: draft.description.trim() || undefined } },
            { init: { signal: abortSignal } },
          )
        : apiClient.hostgroups[":cn"].$patch(
            { param: { cn: draft.cn }, json: { description: draft.description } },
            { init: { signal: abortSignal } },
          )
      ).catch(() => null);
      if (!response?.ok) throw new Error(draft.cn === null ? t().failedCreateGroup : t().failedUpdateGroup);
      setGroupDraft(null);
      return done(draft.cn === null ? href({ group: draft.name.trim() }) : undefined);
    },
    onError: (error) => setFailure(error.message),
  });
  const editGroup = (group: Group) => (
    setFailure(null), setGroupDraft({ cn: group.cn, name: group.cn, description: group.description ?? "" })
  );
  const deleteGroup = async (cn: string) => {
    if (!(await confirm({ title: t().deleteGroup, description: t().deleteGroupConfirm({ name: cn }), confirm: t().delete, danger: true })))
      return;
    await run(
      `group:${cn}`,
      (signal) => apiClient.hostgroups[":cn"].$delete({ param: { cn } }, { init: { signal } }),
      href({ group: null }),
    );
  };

  // a host: description, place, MAC addresses
  const [hostDraft, setHostDraft] = createSignal<{ description: string; locality: string; location: string; macs: string[] } | null>(null);
  const [macErrors, setMacErrors] = createSignal<string[]>([]);
  const editHost = (host: IpaHost) => {
    setFailure(null);
    setMacErrors([]);
    setHostDraft({
      description: host.description ?? "",
      locality: host.locality ?? "",
      location: host.location ?? "",
      macs: [...host.macAddress],
    });
  };
  const saveHost = mutation.create({
    mutation: async (fqdn: string, { abortSignal }) => {
      const draft = hostDraft();
      if (!draft) return;
      const macs = draft.macs.map((value) => normalizeMacAddress(value));
      const errors = macs.map((value, index) =>
        !value ? t().macRequired : !MAC_ADDRESS.test(value) ? t().macFormat : macs.indexOf(value) !== index ? t().duplicateMac : "",
      );
      setMacErrors(errors);
      if (errors.some(Boolean)) return;
      const response = await apiClient[":fqdn"]
        .$patch(
          {
            param: { fqdn },
            json: { description: draft.description, locality: draft.locality, location: draft.location, macAddress: macs },
          },
          { init: { signal: abortSignal } },
        )
        .catch(() => null);
      if (!response?.ok) throw new Error(t().failedUpdateHost);
      setHostDraft(null);
      return done();
    },
    onError: (error) => setFailure(error.message),
  });
  // deleting always asks: the host goes in FreeIPA, and the question names the groups it leaves
  const deleteHost = async (host: IpaHost) => {
    const description =
      host.memberofHostgroup.length > 0
        ? t().deleteHostLosing({ host: host.fqdn, groups: host.memberofHostgroup.join(", ") })
        : t().deleteHostNoGroups({ host: host.fqdn });
    if (!(await confirm({ title: t().deleteHost, description, confirm: t().deleteHost, danger: true }))) return;
    await run(
      `host:${host.fqdn}`,
      (signal) => apiClient[":fqdn"].$delete({ param: { fqdn: host.fqdn } }, { init: { signal } }),
      href({ host: null, group: openGroup() }),
    );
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
  const addToGroups = mutation.create({
    mutation: async (fqdn: string, { abortSignal }) => {
      const chosen = adding() ?? [];
      if (chosen.length === 0) return;
      const failed: string[] = [];
      // FreeIPA added the host, only Cloud's copy lacks it: said as such, and a retry completes the copy
      const notShown: string[] = [];
      for (const hostgroup of chosen) {
        const response = await apiClient[":fqdn"].hostgroups
          .$post({ param: { fqdn }, json: { hostgroup } }, { init: { signal: abortSignal } })
          .catch(() => null);
        if (response?.ok) setAdded((groups) => [...groups, hostgroup]);
        else if (response && (await directoryAccepted(response))) notShown.push(hostgroup);
        else failed.push(hostgroup);
      }
      if (failed.length === 0 && notShown.length === 0) {
        setAdding(null);
        return done();
      }
      setAdding([...failed, ...notShown]);
      const messages = [
        failed.length > 0 ? t().notAddedTo({ groups: failed.join(", ") }) : null,
        notShown.length > 0 ? t().notShownYet({ groups: notShown.join(", ") }) : null,
      ];
      throw new Error(messages.filter(Boolean).join(" "));
    },
    onError: (error) => setFailure(error.message),
  });
  const closeAdding = () => {
    setAdding(null);
    if (added().length > 0) void done();
  };
  /** A quiet copy symbol beside a value; the toast says when it is on the clipboard. */
  const copyButton = (value: string, label: string) => (
    <Button
      variant="ghost"
      icon="copy"
      label={label}
      onClick={() =>
        void navigator.clipboard
          ?.writeText(value)
          .then(() => toast(t().copied, { status: "ok" }))
          .catch(() => toast(t().notDone, { status: "bad" }))
      }
    />
  );

  // the search opens in the list's head line on its symbol or "/", and searches on Enter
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

  // ── What the list shows ───────────────────────────────────────────────────────────────────────────────────────
  const matches = (host: IpaHost) => (props.filter === "nokey" ? keyless(host) : true);
  const emptyMirror = () => props.figures.hostsTotal === 0 && props.groups.length === 0 && !props.search && !props.filter;
  /** The sections of the list in their order: the hosts without a group first, then every group by name. */
  const sections = (): Section[] => {
    const out: Section[] = [];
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
  /** Every host the list shows once, by name: the flat list and the count of a narrowed view. */
  const shownHosts = () => {
    const seen = new Map<string, IpaHost>();
    for (const section of sections()) for (const host of section.hosts) seen.set(host.fqdn, host);
    return [...seen.values()].sort(byName);
  };
  /** Nothing to list: the state takes the whole pane, without the column heads over nothing. */
  const nothing = () => shownHosts().length === 0 && (props.grouping === "none" || emptyGroups().length === 0);
  /** The cron of the schedule in words where it is a common one, else as it stands. */
  const scheduleWords = () => {
    const cron = props.cron?.trim() ?? "";
    const minutes = /^\*\/(\d+) \* \* \* \*$/.exec(cron);
    if (minutes) return t().everyMinutes({ count: Number(minutes[1]) });
    if (cron === "* * * * *") return t().everyMinutes({ count: 1 });
    if (/^\d+ \* \* \* \*$/.test(cron)) return t().everyHour;
    return cron || "–";
  };
  const filterName = (filter: HostsFilter) => (filter === "ungrouped" ? t().filterUngrouped : t().filterNoKey);
  const pager = (paging: { page: number; pages: number }, to: (page: number) => string) =>
    paging.pages > 1 ? (
      <>
        <Text type="meta">{`${number(paging.page)} / ${number(paging.pages)}`}</Text>
        <Button variant="ghost" icon="chevron-left" href={to(paging.page - 1)} disabled={paging.page <= 1} label={t().previous} />
        <Button variant="ghost" icon="chevron-right" href={to(paging.page + 1)} disabled={paging.page >= paging.pages} label={t().next} />
      </>
    ) : undefined;

  // The rows of a host's groups are drawn again with every page; a removal belongs to the screen.
  const groupRemovals = mutation.keyed((_key: string) => ({
    mutation: async ([fqdn, cn]: [fqdn: string, cn: string], { abortSignal }) => {
      const response = await apiClient[":fqdn"].hostgroups.$delete(
        { param: { fqdn }, json: { hostgroup: cn } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().notDone);
      return done();
    },
  }));
  const groupRemoval = (fqdn: string, cn: string) => groupRemovals(JSON.stringify([fqdn, cn]));

  // ── Records ───────────────────────────────────────────────────────────────────────────────────────────────────
  const hostRecord = (host: IpaHost) => {
    // back to the group this host was opened from
    const back = openGroup() ? href({ group: openGroup(), host: null, hostsPage: props.group?.paging.page }) : href({ host: null });
    return (
      <Pane
        detail
        headScrolls
        label={host.fqdn}
        back={{ label: openGroup() ?? t().hosts, href: back }}
        head={
          <RecordHead
            mark={{ icon: osIcon(host.osVersion) }}
            name={host.fqdn}
            meta={[host.description, place(host), system(host)].filter(Boolean).join(" · ") || undefined}
            facts={[
              { label: t().memberOf, value: number(host.memberofHostgroup.length) },
              { label: t().macAddressesLabel, value: number(host.macAddress.length) },
              { label: t().sshKeys, value: number(host.sshFingerprints.length), status: keyless(host) ? "warn" : undefined },
            ]}
            note={keyless(host) ? { tone: "warn", icon: "key-off", title: t().noKeyTitle, text: t().noKeyText } : undefined}
            actions={
              <>
                {copyButton(host.fqdn, t().copyName)}
                <Button icon="pencil" onClick={() => editHost(host)}>
                  {t().edit}
                </Button>
                <Menu
                  variant="ghost"
                  label={t().moreActionsFor({ name: host.fqdn })}
                  items={[{ label: t().deleteHost, icon: "trash", danger: true, onClick: () => void deleteHost(host) }]}
                />
                <Button variant="ghost" icon="x" label={t().close} href={back} closes />
              </>
            }
          />
        }
      >
        <Canvas label={host.fqdn}>
          <Port accent={props.accent} record label={host.fqdn}>
            <HostBody
              ctx={ctx()}
              host={host}
              groups={props.groups}
              lastSyncedAt={props.figures.lastSyncedAt}
              addToGroup={
                <Button variant="ghost" icon="plus" onClick={() => (setFailure(null), setAdding([]))}>
                  {t().addToGroup}
                </Button>
              }
              remove={(cn) => {
                const remove = groupRemoval(host.fqdn, cn);
                return (
                  <Button
                    variant="ghost"
                    danger
                    icon="minus"
                    mutation={remove}
                    failed={t().notDone}
                    onClick={async () => {
                      const agreed = await confirm({
                        title: t().removeFromGroup,
                        description: t().removeFromGroupConfirm({ host: host.fqdn, group: cn }),
                        confirm: t().remove,
                        danger: true,
                      });
                      if (agreed) void remove.mutate([host.fqdn, cn]);
                    }}
                  >
                    {t().remove}
                  </Button>
                );
              }}
              copy={copyButton}
            />
          </Port>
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
                mutation={addToGroups}
                failed={false}
                disabled={(adding() ?? []).length === 0}
                action={() => void addToGroups.mutate(host.fqdn)}
              >
                {t().add}
              </Button>
            </>
          }
        >
          <Show when={failure()}>{(text) => <Notice tone="bad">{text()}</Notice>}</Show>
          <Field label={t().hostgroups}>
            <Select
              multiple
              placeholder={t().searchGroups}
              noResults={t().noGroupFound}
              value={adding() ?? []}
              onChange={setAdding}
              load={loadGroups(() => [...host.memberofHostgroup, ...added()])}
            />
          </Field>
        </Dialog>
        <Dialog
          title={t().editNamed({ name: host.fqdn })}
          open={hostDraft() !== null}
          onOpenChange={(open) => !open && setHostDraft(null)}
          foot={
            <>
              <Button onClick={() => setHostDraft(null)}>{t().cancel}</Button>
              <Button variant="primary" icon="check" mutation={saveHost} failed={false} action={() => void saveHost.mutate(host.fqdn)}>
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
                      danger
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
    const back = href({ group: null });
    return (
      <Pane
        detail
        headScrolls
        label={group.cn}
        back={{ label: t().hosts, href: back }}
        head={
          <RecordHead
            mark={{ icon: "stack-2", color: props.accent }}
            name={group.cn}
            meta={group.description ?? t().noDescription}
            facts={[
              { label: t().hosts, value: number(group.hostTotal) },
              { label: t().nested, value: number(group.hostgroups.length) },
              {
                label: t().filterNoKey,
                value: number(group.hostDetails.filter(keyless).length),
                status: group.hostDetails.some(keyless) ? "warn" : undefined,
              },
            ]}
            actions={
              <>
                <Button icon="pencil" onClick={() => editGroup(group)}>
                  {t().edit}
                </Button>
                <Menu
                  variant="ghost"
                  label={t().moreActionsFor({ name: group.cn })}
                  items={[{ label: t().deleteGroup, icon: "trash", danger: true, onClick: () => void deleteGroup(group.cn) }]}
                />
                <Button variant="ghost" icon="x" label={t().close} href={back} closes />
              </>
            }
          />
        }
      >
        <Canvas label={group.cn}>
          <Port accent={props.accent} record label={t().hostgroup}>
            <GroupBody
              ctx={ctx()}
              group={group}
              groups={props.groups}
              hostHref={(fqdn) => href({ group: group.cn, host: fqdn, hostsPage: paging.page })}
              pager={pager(paging, (page) => href({ group: group.cn, hostsPage: page }))}
            />
          </Port>
        </Canvas>
      </Pane>
    );
  };

  const missing = (text: string) => (
    <Pane detail label={text} back={{ label: t().hosts, href: href({ group: null, host: null }) }}>
      <Empty illustration={<Illustration name="missing" />} text={text} />
    </Pane>
  );

  return (
    <AdminWorkspace
      nav={props.nav}
      // the table keeps the whole width while nothing is open; a record opens beside it
      // the detail at least 360 and the list at least 300, as in the mockup at 1024: the admin bar stays beside them
      detail={props.group || props.host ? 360 : undefined}
      // the list floats "Hostgruppe" on the phone; an empty mirror's way on is its sync, in its empty state. With a
      // group or host open there is none: on the phone the record is a page of its own
      primary={emptyMirror() || props.group || props.host ? undefined : { label: t().hostgroupShort, icon: "plus", onClick: newGroup }}
      // the first sync is the state's own action; its schedule stays in reach before there is a host
      head={
        emptyMirror() ? (
          <Bar
            start={<Text type="body">{t().hosts}</Text>}
            end={
              <Button icon="clock" onClick={() => void openSchedule()}>
                {t().changeSchedule}
              </Button>
            }
          />
        ) : undefined
      }
      top={
        emptyMirror() ? undefined : (
          <Canvas label={t().mirror}>
            <Show when={!props.group && !props.host}>
              <h1 class="sr-only">{t().hosts}</h1>
            </Show>
            <Port accent={props.accent}>
              <Band
                ctx={ctx()}
                figures={props.figures}
                syncing={syncAccepted()}
                schedule={scheduleWords()}
                onSchedule={() => void openSchedule()}
                action={
                  <Show
                    when={syncAccepted()}
                    fallback={
                      <Show when={!props.figures.overdue}>
                        <Button icon="refresh" mutation={sync} failed={t().notDone} action={() => void sync.mutate()}>
                          {t().syncNow}
                        </Button>
                      </Show>
                    }
                  >
                    <Button icon="file-text" href={LOGS}>
                      {t().logs}
                    </Button>
                  </Show>
                }
                alertActions={
                  <>
                    <Button icon="file-text" href={LOGS}>
                      {t().logs}
                    </Button>
                    <Button icon="refresh" mutation={sync} failed={t().notDone} action={() => void sync.mutate()}>
                      {t().syncAgain}
                    </Button>
                  </>
                }
              />
              <Toolbar
                ctx={ctx()}
                clearFilter={href({ filter: null })}
                narrowed={Boolean(props.filter || props.search)}
                count={t().shownOfHosts({ shown: number(shownHosts().length), total: number(props.figures.hostsTotal) })}
                filterMenu={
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
                }
                groupingMenu={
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
                }
                reset={
                  <Button variant="ghost" href={href({ filter: null, search: "", group: null, host: null })}>
                    {t().reset}
                  </Button>
                }
                searchOpen={searching()}
                search={
                  <Show
                    when={searching()}
                    fallback={<Button variant="ghost" icon="search" label={`${t().searchHosts} (/)`} onClick={openSearch} />}
                  >
                    <Input
                      type="search"
                      icon="search"
                      label={t().searchHosts}
                      placeholder={t().searchHosts}
                      value={props.search}
                      onKeyDown={(event) => {
                        if (isComposingKey(event)) return;
                        const input = event.currentTarget as HTMLInputElement;
                        if (event.key === "Enter")
                          void swapPage(href({ search: input.value.trim(), group: null, host: null }), { replace: true });
                        if (event.key === "Escape") {
                          if (props.search) void swapPage(href({ search: "", group: null, host: null }), { replace: true });
                          else setSearching(false);
                        }
                      }}
                    />
                  </Show>
                }
                primary={
                  <Button variant="primary" icon="plus" floats onClick={newGroup}>
                    {t().newGroup}
                  </Button>
                }
              />
            </Port>
          </Canvas>
        )
      }
    >
      <Pane.Split>
        <Pane label={t().hosts} scrollKey="ipa-hosts" width={props.group || props.host ? { min: 300, default: 560 } : undefined}>
          <Show
            when={!nothing()}
            fallback={
              <>
                <Show when={emptyMirror() && sync.error()}>
                  <Notice tone="bad">{t().syncFailed}</Notice>
                </Show>
                <Show
                  // without a search and a filter nothing was looked for: there are host groups, but no host yet
                  when={emptyMirror() || (!props.search && !props.filter)}
                  fallback={
                    <Empty
                      illustration={<Illustration name={props.filter ? "filter" : "search"} />}
                      text={t().noMatch}
                      inlineAction={
                        props.filter
                          ? { label: t().clearFilter, href: href({ filter: null, group: null, host: null }), replace: true }
                          : { label: t().clearSearch, href: href({ search: "", group: null, host: null }), replace: true }
                      }
                    />
                  }
                >
                  <Empty
                    illustration={<Illustration name="welcome" />}
                    title={t().emptyTitle}
                    text={t().emptyText({ schedule: scheduleWords() })}
                    inlineAction={{ label: t().syncFirst, busy: sync.loading(), onClick: () => void sync.mutate() }}
                  />
                </Show>
                {/* the filter for hosts without keys reads one page of groups: another page may hold a match */}
                <Show when={pager(props.paging, (page) => href({ page }))}>{(pages) => <Bar end={pages()} />}</Show>
              </>
            }
          >
            <Canvas label={t().hosts}>
              <Port accent={props.accent} open={Boolean(props.group || props.host)}>
                <HostList
                  ctx={ctx()}
                  grouped={props.grouping === "group"}
                  sections={sections()}
                  flat={shownHosts()}
                  emptyGroups={emptyGroups()}
                  pager={pager(props.paging, (page) => href({ page }))}
                />
              </Port>
            </Canvas>
          </Show>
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
            <Button variant="primary" icon="check" mutation={saveGroup} failed={false} action={() => void saveGroup.mutate()}>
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
        open={scheduleOpen()}
        onOpenChange={setScheduleOpen}
        foot={
          <>
            <Button onClick={() => setScheduleOpen(false)}>{t().cancel}</Button>
            <Button
              variant="primary"
              icon="check"
              mutation={saveSchedule}
              failed={false}
              disabled={!schedule()?.loaded || scheduleRead.loading() || scheduleRead.refreshing() || !!scheduleRead.error()}
              action={() => void saveSchedule.mutate()}
            >
              {t().save}
            </Button>
          </>
        }
      >
        <Show when={failure()}>{(text) => <Notice tone="bad">{text()}</Notice>}</Show>
        <Show
          when={!scheduleRead.error()}
          fallback={<Failed text={t().scheduleLoadFailed} onRetry={() => setScheduleRequest((request) => request + 1)} />}
        >
          <Field label={t().syncSchedule} hint={t().syncScheduleDescription({ timezone: schedule()?.timezone ?? "" })}>
            <Input
              value={scheduleRead.loading() || scheduleRead.refreshing() ? "" : (schedule()?.cron ?? "")}
              disabled={!schedule()?.loaded || scheduleRead.loading() || scheduleRead.refreshing()}
              placeholder={scheduleRead.loading() || scheduleRead.refreshing() ? undefined : "*/5 * * * *"}
              onInput={(cron) => setSchedule((value) => value && { ...value, cron })}
            />
          </Field>
        </Show>
      </Dialog>
    </AdminWorkspace>
  );
}
