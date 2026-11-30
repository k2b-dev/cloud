// MOCKUP PORT: cloud-dev/ipa-hosts-v2 v9 (approved 30.11.). The mockup's markup nearly 1:1, styled by
// `styles/hosts.port.css` under `.ih`. This module draws only: it imports nothing of @k2b/ui v2, so its markup is free
// to carry the port's classes, and it stands inside the Hosts screen's Canvas. The deeds (buttons, menus, the search
// field) come in as slots from `HostsScreen.tsx`, built with @k2b/ui.

import { For, type JSX, Show } from "solid-js";
import type { IpaHost, IpaHostgroup } from "@/contracts";
import type { hostMessages } from "../messages";
import { readFingerprint } from "./ssh-fingerprint";

type Text = ReturnType<typeof hostMessages.resolve>["t"];
export type HostsFilter = "ungrouped" | "nokey";
export type Group = IpaHostgroup & { hostDetails: IpaHost[] };

/** What every part of the port needs: the words, numbers and times of the page's language, and its addresses. */
export type PortContext = {
  t: Text;
  number: (value: number) => string;
  when: (iso: string) => string;
  /** The address of a host or a group, open beside the list. */
  hostHref: (fqdn: string) => string;
  groupHref: (cn: string) => string;
  filterHref: (filter: HostsFilter) => string;
  filter: HostsFilter | null;
  selectedHost: string | null;
  selectedGroup: string | null;
};

/** The sign of a host's system: a brand where Tabler has one, a router for RouterOS, else a server. */
export const osIcon = (os: string | null) =>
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

/** A key's type without the `ssh-` of its algorithm name, as the mockup writes it: `ed25519`, `rsa`. */
export const keyType = (type: string | null | undefined) => type?.replace(/^ssh-/, "") ?? null;

export const keyless = (host: IpaHost) => host.sshFingerprints.length === 0;
export const place = (host: IpaHost) => [host.locality, host.location].filter(Boolean).join(" · ");
const system = (host: IpaHost) => [host.osVersion, host.platform].filter(Boolean).join(" · ");
const keyTypes = (host: IpaHost) =>
  [...new Set(host.sshFingerprints.map((fingerprint) => keyType(readFingerprint(fingerprint).type)).filter(Boolean))].join(", ") || "–";

/** A Tabler icon as decoration. */
const I = (props: { name: string }) => <i class={`ti ti-${props.name}`} aria-hidden="true" />;

/** A host's name as the list shows it: the short name strong, the domain quiet. */
export const HostName = (props: { fqdn: string }) => {
  const dot = () => props.fqdn.indexOf(".");
  return (
    <>
      <b>{dot() > 0 ? props.fqdn.slice(0, dot()) : props.fqdn}</b>
      <em>{dot() > 0 ? props.fqdn.slice(dot()) : ""}</em>
    </>
  );
};

const OsSign = (props: { os: string | null; unknown: string }) => (
  <span class="ih-os" title={props.os ?? props.unknown}>
    <I name={osIcon(props.os)} />
  </span>
);
const GroupSign = (props: { warn?: boolean; small?: boolean }) => (
  <span class="ih-gs" data-warn={props.warn ? "" : undefined} data-sm={props.small ? "" : undefined}>
    <I name={props.warn ? "stack-pop" : "stack-2"} />
  </span>
);
const Dash = (props: { text: string | null | undefined }) => <>{props.text || <span class="ih-muted">–</span>}</>;
const KeyCell = (props: { ctx: PortContext; host: IpaHost }) => (
  <Show when={!keyless(props.host)} fallback={<span class="ih-state ih-warn">{props.ctx.t.noKey}</span>}>
    <span class="ih-mono ih-quiet">{keyTypes(props.host)}</span>
  </Show>
);

/** The root of the port, in the app's colour; `open` while a record stands beside the list. */
export const Port = (props: { accent: string; open?: boolean; record?: boolean; label?: string; children: JSX.Element }) =>
  props.record ? (
    <section class="ih ih-det" aria-label={props.label} style={{ "--ih-app": props.accent }}>
      {props.children}
    </section>
  ) : (
    <div class="ih" data-open={props.open ? "" : undefined} style={{ "--ih-app": props.accent }}>
      {props.children}
    </div>
  );

/** The band: the mirror's size, its freshness and what needs a hand (identity B). */
export const Band = (props: {
  ctx: PortContext;
  figures: {
    hostsTotal: number;
    groupsAll: number;
    ungroupedAll: number;
    lastSyncedAt: string | null;
    overdue: boolean;
    withoutKeys: number;
    firstWithoutKeys: string | null;
    firstUngrouped: string | null;
  };
  syncing: boolean;
  schedule: string;
  onSchedule: () => void;
  /** "Jetzt abgleichen", or "Protokolle" while a sync runs. */
  action: JSX.Element;
  /** The ways on from an overdue sync: its logs and another sync. */
  alertActions: JSX.Element;
}) => {
  const t = () => props.ctx.t;
  const n = (value: number) => props.ctx.number(value);
  const f = () => props.figures;
  return (
    <section class="ih-band" aria-label={t().mirror}>
      <div class="ih-top">
        <div class="ih-fig">
          <div class="ih-n">
            <b>{n(f().hostsTotal)}</b>
            <span>{t().fromFreeIpa}</span>
          </div>
          <div class="ih-m">{t().inGroups({ count: n(f().groupsAll) })}</div>
        </div>
        <div class="ih-sync">
          <div>
            <div class="ih-s1">
              <Show
                when={props.syncing}
                fallback={
                  <span class={f().overdue ? "ih-state ih-bad" : "ih-state"}>
                    {f().overdue
                      ? t().syncOverdue
                      : f().lastSyncedAt
                        ? t().syncedWhen({ when: props.ctx.when(f().lastSyncedAt ?? "") })
                        : t().notSyncedYet}
                  </span>
                }
              >
                <span class="ih-state ih-run">{t().syncStarted}</span>
              </Show>
            </div>
            <div class="ih-s2">
              {t().scheduleLabel}{" "}
              <button type="button" class="ih-link" onClick={() => props.onSchedule()}>
                {props.schedule}
              </button>
            </div>
          </div>
          <div class="ih-acts">{props.action}</div>
        </div>
      </div>
      <Show when={f().overdue && f().lastSyncedAt}>
        {(last) => (
          <div class="ih-alert">
            <I name="alert-circle" />
            <div>
              {t().overdueTitle({ when: props.ctx.when(last()) })}
              <span class="ih-sub">{t().overdueText}</span>
            </div>
            <div class="ih-acts">{props.alertActions}</div>
          </div>
        )}
      </Show>
      <Show when={f().ungroupedAll > 0 || f().withoutKeys > 0}>
        <ul class="ih-ex" aria-label={t().exceptions}>
          <Show when={f().ungroupedAll > 0}>
            <li>
              <a class="ih-exr" href={props.ctx.filterHref("ungrouped")}>
                <span class="ih-state ih-warn" />
                <b>{f().ungroupedAll === 1 ? t().ungroupedHostCount : t().ungroupedHostsCount({ count: n(f().ungroupedAll) })}</b>
                <Show when={f().firstUngrouped}>
                  {(first) => (
                    <span class="ih-who">
                      {f().ungroupedAll > 1 ? t().nameAndMore({ name: first(), count: n(f().ungroupedAll - 1) }) : first()}
                    </span>
                  )}
                </Show>
                <span class="ih-go">
                  <I name="chevron-right" />
                </span>
              </a>
            </li>
          </Show>
          <Show when={f().withoutKeys > 0}>
            <li>
              <a class="ih-exr" href={props.ctx.filterHref("nokey")}>
                <span class="ih-state ih-warn" />
                <b>{t().withoutKeyCount({ count: n(f().withoutKeys) })}</b>
                <Show when={f().firstWithoutKeys}>
                  {(first) => (
                    <span class="ih-who">
                      {f().withoutKeys > 1 ? t().nameAndMore({ name: first(), count: n(f().withoutKeys - 1) }) : first()}
                    </span>
                  )}
                </Show>
                <span class="ih-go">
                  <I name="chevron-right" />
                </span>
              </a>
            </li>
          </Show>
        </ul>
      </Show>
    </section>
  );
};

/** The list's head line: the active filter, "+ Filter", the grouping, then the count, the search and the main action. */
export const Toolbar = (props: {
  ctx: PortContext;
  /** The filter's chip and the way to remove it. */
  clearFilter: string;
  narrowed: boolean;
  count: string;
  filterMenu: JSX.Element;
  groupingMenu: JSX.Element;
  reset: JSX.Element;
  search: JSX.Element;
  searchOpen: boolean;
  primary: JSX.Element;
}) => {
  const name = (filter: HostsFilter) => (filter === "ungrouped" ? props.ctx.t.filterUngrouped : props.ctx.t.filterNoKey);
  return (
    <div class="ih-tool" data-filtered={props.narrowed ? "" : undefined}>
      <Show when={props.ctx.filter}>
        {(filter) => (
          <span class="ih-fchip">
            <I name={filter() === "ungrouped" ? "stack-pop" : "key-off"} />
            {name(filter())}
            <a class="ih-x" href={props.clearFilter} aria-label={props.ctx.t.removeFilter({ name: name(filter()) })}>
              <I name="x" />
            </a>
          </span>
        )}
      </Show>
      {props.filterMenu}
      {props.groupingMenu}
      <span class="ih-end">
        <Show when={props.narrowed}>
          <span class="ih-cnt">{props.count}</span>
          {props.reset}
        </Show>
        <span class={props.searchOpen ? "ih-srch" : undefined}>{props.search}</span>
        <span class="ih-primary">{props.primary}</span>
      </span>
    </div>
  );
};

/** One section of the list: a group with the hosts it shows (the hosts without a group have no `cn`). */
export type Section = { group: { cn: string | null; description: string | null; hostgroups: string[] }; hosts: IpaHost[] };

const HostRow = (props: { ctx: PortContext; host: IpaHost }) => {
  const t = () => props.ctx.t;
  return (
    <a
      class="ih-grid ih-hr"
      href={props.ctx.hostHref(props.host.fqdn)}
      data-sel={props.ctx.selectedHost === props.host.fqdn ? "" : undefined}
    >
      <span class="ih-h">
        <OsSign os={props.host.osVersion} unknown={t().unknown} />
        <span class="ih-t">
          <span class="ih-l1">
            <HostName fqdn={props.host.fqdn} />
          </span>
          <span class="ih-ph2">
            {[place(props.host), props.host.osVersion].filter(Boolean).join(" · ")}
            <Show when={keyless(props.host)}>
              {place(props.host) || props.host.osVersion ? " · " : ""}
              <span class="ih-warn-ink">{t().noKey}</span>
            </Show>
          </span>
        </span>
      </span>
      <span class="ih-c2 ih-c-desc">
        <Dash text={props.host.description} />
      </span>
      <span class="ih-c3 ih-c-place">
        <Dash text={place(props.host)} />
      </span>
      <span class="ih-c3 ih-c-sys">
        <Dash text={system(props.host)} />
      </span>
      <span class="ih-c-mac">
        <Show when={props.host.macAddress.length > 0} fallback={<span class="ih-muted">–</span>}>
          <span class="ih-mono">{props.host.macAddress[0]}</span>
          <Show when={props.host.macAddress.length > 1}>
            {" "}
            <span class="ih-muted">+{props.ctx.number(props.host.macAddress.length - 1)}</span>
          </Show>
        </Show>
      </span>
      <span class="ih-c-key">
        <KeyCell ctx={props.ctx} host={props.host} />
      </span>
    </a>
  );
};

const GroupHead = (props: { ctx: PortContext; section: Section; first: boolean }) => {
  const t = () => props.ctx.t;
  const missing = () => props.section.hosts.filter(keyless).length;
  const cn = () => props.section.group.cn;
  const parts = () => (
    <>
      <GroupSign warn={cn() === null} />
      <span class="ih-nm">{cn() ?? t().withoutGroup}</span>
      <span class="ih-c">{props.ctx.number(props.section.hosts.length)}</span>
      <Show when={props.section.group.description}>
        <span class="ih-d">{props.section.group.description}</span>
      </Show>
      <Show when={props.section.group.hostgroups.length > 0}>
        <span class="ih-nest">
          <I name="corner-down-right" />
          {t().contains({ what: props.section.group.hostgroups.join(", ") })}
        </span>
      </Show>
      <span class="ih-end">
        <Show when={missing() > 0 && props.ctx.filter !== "nokey"}>
          <span class="ih-state ih-warn ih-flag">{t().keylessCount({ count: props.ctx.number(missing()) })}</span>
        </Show>
        <Show when={cn() !== null}>
          <span class="ih-go">
            <I name="chevron-right" />
          </span>
        </Show>
      </span>
    </>
  );
  return (
    <Show
      when={cn()}
      fallback={
        <div class="ih-gh" data-first={props.first ? "" : undefined}>
          {parts()}
        </div>
      }
    >
      {(name) => (
        <a
          class="ih-gh"
          href={props.ctx.groupHref(name())}
          data-first={props.first ? "" : undefined}
          data-sel={props.ctx.selectedGroup === name() ? "" : undefined}
        >
          {parts()}
        </a>
      )}
    </Show>
  );
};

/** The hosts: under their groups, or flat by name; a quiet line names the empty groups; then the pager. */
export const HostList = (props: {
  ctx: PortContext;
  grouped: boolean;
  sections: Section[];
  flat: IpaHost[];
  emptyGroups: string[];
  pager: JSX.Element;
}) => {
  const t = () => props.ctx.t;
  return (
    <nav class="ih-lst" aria-label={t().hostsByGroup}>
      <div class="ih-grid ih-ch" aria-hidden="true">
        <span>{t().host}</span>
        <span class="ih-c-desc">{t().description}</span>
        <span class="ih-c-place">{t().place}</span>
        <span class="ih-c-sys">{t().system}</span>
        <span class="ih-c-mac">{t().macColumn}</span>
        <span class="ih-c-key">{t().ssh}</span>
      </div>
      <Show
        when={props.grouped}
        fallback={
          <Show when={props.flat.length > 0} fallback={<p class="ih-none">{t().noMatch}</p>}>
            <For each={props.flat}>{(host) => <HostRow ctx={props.ctx} host={host} />}</For>
          </Show>
        }
      >
        <Show when={props.sections.length > 0} fallback={<p class="ih-none">{t().noMatch}</p>}>
          <For each={props.sections}>
            {(section, index) => (
              <>
                <GroupHead ctx={props.ctx} section={section} first={index() === 0} />
                <For each={section.hosts}>{(host) => <HostRow ctx={props.ctx} host={host} />}</For>
              </>
            )}
          </For>
        </Show>
        <Show when={props.emptyGroups.length > 0}>
          <div class="ih-eg">
            <I name="stack-2" />
            <span>{t().emptyGroups({ count: props.emptyGroups.length })}</span>
            <For each={props.emptyGroups}>
              {(cn, index) => (
                <>
                  <Show when={index() > 0}>
                    <span class="ih-sep">·</span>
                  </Show>
                  <a href={props.ctx.groupHref(cn)}>{cn}</a>
                </>
              )}
            </For>
          </div>
        </Show>
      </Show>
      <Show when={props.pager}>
        <div class="ih-pages">{props.pager}</div>
      </Show>
      <div class="ih-tail" />
    </nav>
  );
};

/** A mirror that holds nothing yet: what it is, when the first sync runs, and the ways to start it. */
export const EmptyMirror = (props: { ctx: PortContext; schedule: string; actions: JSX.Element }) => (
  <div class="ih-empty">
    <span class="ih-ic">
      <I name="server" />
    </span>
    <div>
      <h2>{props.ctx.t.emptyTitle}</h2>
      <p class="ih-t2">{props.ctx.t.emptyText({ schedule: props.schedule })}</p>
      <div class="ih-acts">{props.actions}</div>
    </div>
  </div>
);

/** The head of an open record: its sign, name, line and deeds, its three figures and its one problem. */
export const RecordHead = (props: {
  ctx: PortContext;
  icon: string;
  group?: boolean;
  name: JSX.Element;
  copy?: JSX.Element;
  meta: string;
  /** The edit deed with its words, and the same as its symbol for a narrow record. */
  edit: JSX.Element;
  editIcon: JSX.Element;
  deeds: JSX.Element;
  close: JSX.Element;
  figures: { label: string; value: number; warn?: boolean }[];
  problem?: { title: string; text: string };
}) => (
  <div class="ih-bhead">
    <div class="ih-top">
      <span class="ih-sg" data-group={props.group ? "" : undefined}>
        <I name={props.icon} />
      </span>
      <div class="ih-who">
        <h1>
          <span class="ih-t">{props.name}</span>
          <Show when={props.copy}>
            <span class="ih-cpy">{props.copy}</span>
          </Show>
        </h1>
        <div class="ih-meta">{props.meta}</div>
      </div>
      <div class="ih-acts">
        <span class="ih-ew">{props.edit}</span>
        <span class="ih-en">{props.editIcon}</span>
        {props.deeds}
        <span class="ih-close">{props.close}</span>
      </div>
    </div>
    <dl class="ih-bfig">
      <For each={props.figures}>
        {(figure) => (
          <div>
            <dt>{figure.label}</dt>
            <dd data-warn={figure.warn ? "" : undefined}>{props.ctx.number(figure.value)}</dd>
          </div>
        )}
      </For>
    </dl>
    <Show when={props.problem}>
      {(problem) => (
        <div class="ih-prob">
          <I name="key-off" />
          <div>
            {problem().title}
            <span>{problem().text}</span>
          </div>
        </div>
      )}
    </Show>
  </div>
);

/** An open host's sections: its facts, its groups, its MAC addresses and keys, and where the mirror comes from. */
export const HostBody = (props: {
  ctx: PortContext;
  host: IpaHost;
  groups: readonly Group[];
  lastSyncedAt: string | null;
  addToGroup: JSX.Element;
  remove: (cn: string) => JSX.Element;
  copy: (value: string, label: string) => JSX.Element;
}) => {
  const t = () => props.ctx.t;
  const host = () => props.host;
  return (
    <>
      <div class="ih-dbody">
        <div class="ih-sec">
          <div class="ih-sh">
            <h2>{t().details}</h2>
          </div>
          <dl class="ih-facts">
            <dt>{t().description}</dt>
            <dd data-none={host().description ? undefined : ""}>{host().description ?? t().none}</dd>
            <dt>{t().locality}</dt>
            <dd data-none={host().locality ? undefined : ""}>{host().locality ?? t().none}</dd>
            <dt>{t().location}</dt>
            <dd data-none={host().location ? undefined : ""}>{host().location ?? t().none}</dd>
            <dt>{t().system}</dt>
            <dd data-none={host().osVersion ? undefined : ""}>{host().osVersion ?? t().unknown}</dd>
            <dt>{t().platform}</dt>
            <dd class="ih-mono">{host().platform ?? "–"}</dd>
          </dl>
        </div>
        <div class="ih-sec" data-right="">
          <div class="ih-sh">
            <h2>{t().memberOf}</h2>
            <span class="ih-c">{props.ctx.number(host().memberofHostgroup.length)}</span>
            <span class="ih-end">{props.addToGroup}</span>
          </div>
          <Show when={host().memberofHostgroup.length > 0} fallback={<p class="ih-note">{t().noGroupYet}</p>}>
            <For each={host().memberofHostgroup}>
              {(cn) => (
                <div class="ih-vrow">
                  <GroupSign small />
                  <a class="ih-b" href={props.ctx.groupHref(cn)}>
                    <b>{cn}</b>
                    <Show when={props.groups.find((group) => group.cn === cn)?.description}>
                      {(description) => <em> · {description()}</em>}
                    </Show>
                  </a>
                  <span class="ih-x">{props.remove(cn)}</span>
                </div>
              )}
            </For>
          </Show>
        </div>
        <div class="ih-sec">
          <div class="ih-sh">
            <h2>{t().macAddressesLabel}</h2>
            <span class="ih-c">{props.ctx.number(host().macAddress.length)}</span>
          </div>
          <Show when={host().macAddress.length > 0} fallback={<p class="ih-note">{t().noMacYet}</p>}>
            <For each={host().macAddress}>
              {(mac) => (
                <div class="ih-vrow">
                  <span class="ih-b ih-mono">{mac}</span>
                  <span class="ih-cpy">{props.copy(mac, t().copyValue({ value: mac }))}</span>
                </div>
              )}
            </For>
          </Show>
        </div>
        <Show when={host().sshFingerprints.length > 0}>
          <div class="ih-sec">
            <div class="ih-sh">
              <h2>{t().sshKeys}</h2>
              <span class="ih-c">{props.ctx.number(host().sshFingerprints.length)}</span>
            </div>
            <For each={host().sshFingerprints}>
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
                    <span class="ih-cpy">{props.copy(key.hash, t().copyValue({ value: keyType(key.type) ?? t().sshKey }))}</span>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>
      </div>
      <div class="ih-srcline">
        <I name="arrows-exchange" />
        {props.lastSyncedAt ? t().mirrored({ when: props.ctx.when(props.lastSyncedAt) }) : t().mirroredNever}
      </div>
    </>
  );
};

/** An open group's sections: its hosts with their place and key, and its sub-groups. */
export const GroupBody = (props: {
  ctx: PortContext;
  group: Group & { hostTotal: number };
  groups: readonly Group[];
  hostHref: (fqdn: string) => string;
  pager: JSX.Element;
}) => {
  const t = () => props.ctx.t;
  const hosts = () => [...props.group.hostDetails].sort((a, b) => a.fqdn.localeCompare(b.fqdn));
  return (
    <div class="ih-dbody">
      <div class="ih-sec">
        <div class="ih-sh">
          <h2>{t().hosts}</h2>
          <span class="ih-c">{props.ctx.number(props.group.hostTotal)}</span>
        </div>
        <Show when={hosts().length > 0} fallback={<p class="ih-note">{t().noHostsInGroup}</p>}>
          <For each={hosts()}>
            {(host) => (
              <a class="ih-vrow" href={props.hostHref(host.fqdn)}>
                <OsSign os={host.osVersion} unknown={t().unknown} />
                <span class="ih-b">
                  <HostName fqdn={host.fqdn} />
                </span>
                <span class="ih-r ih-pl">{place(host)}</span>
                <span class="ih-k">
                  <KeyCell ctx={props.ctx} host={host} />
                </span>
              </a>
            )}
          </For>
        </Show>
        <Show when={props.pager}>
          <div class="ih-pages">{props.pager}</div>
        </Show>
        <p class="ih-note">{t().addHostNote}</p>
      </div>
      <div class="ih-sec" data-right="">
        <div class="ih-sh">
          <h2>{t().nested}</h2>
          <span class="ih-c">{props.ctx.number(props.group.hostgroups.length)}</span>
        </div>
        <For each={props.group.hostgroups}>
          {(sub) => {
            const found = props.groups.find((candidate) => candidate.cn === sub);
            return (
              <a class="ih-vrow" href={props.ctx.groupHref(sub)}>
                <GroupSign small />
                <span class="ih-b">
                  <b>{sub}</b>
                  <Show when={found?.description}>{(description) => <em> · {description()}</em>}</Show>
                </span>
                <Show when={found}>{(match) => <span class="ih-r">{t().hostCount({ count: match().hostDetails.length })}</span>}</Show>
              </a>
            );
          }}
        </For>
        <p class="ih-note">{t().nestedNote({ cn: props.group.cn })}</p>
      </div>
    </div>
  );
};
