import { useLocale } from "@k2b/ui";
import { Avatar, Canvas, Icon, Menu, Pane, Workspace } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import AccountsNav from "../AccountsNav";
import type { AuditRow } from "../audit/rows";
import { useAccountsMessages } from "../messages";
import { useOverviewMessages } from "./messages";

/** A log page the overview links to; `label` names a word of the Accounts catalog. */
export type OverviewLogLink = {
  href: string;
  label: "syncLogs" | "ipaBackfill" | "localUserBackfill" | "guestBackfill" | "reminderRuns" | "deletedAccounts" | "reminderHistory";
};

/** One change of the audit log as the overview tells it: worded and dated by the server (`audit/rows.ts`). */
export type OverviewActivity = AuditRow;

export type OverviewRun = { run: "ipaSync" | "ipaDemotion" | "reminders"; runs: number; failed: number };

/** What waits today, the account runs and the newest changes of the audit log. */
export type OverviewAdmin = {
  accounts: { total: number; freeIpa: number; local: number };
  openRequests: number;
  expiring: { freeIpa: number; local: number; guests: number };
  /** When the last FreeIPA sync ran, relative to the page's time; null when none ran yet. */
  lastSync: string | null;
  health: OverviewRun[];
  window: number;
  /** The newest changes of the audit log; null when it could not be read. */
  activity: OverviewActivity[] | null;
  logs: OverviewLogLink[];
};

/** A group of the person: theirs to manage, or one they belong to. */
export type OverviewGroup = {
  id: string;
  name: string;
  description: string | null;
  provider: "ipa" | "local";
  managed: boolean;
  href: string;
};

export type OverviewScreenProps = {
  me: {
    name: string;
    uid: string;
    image?: string;
    profile: "user" | "guest";
    provider: "ipa" | "local";
    /** The expiry date, formatted by the server; null when the account never expires. */
    expires: string | null;
    expired: boolean;
  };
  /** How many groups the person belongs to, and the list of all groups. */
  groups: { memberCount: number; allHref: string };
  /** The person's own groups, the managed ones first, at most a handful. */
  myGroups: OverviewGroup[];
  admin: OverviewAdmin;
  pendingRequests: number;
};

/** Each kind of thing has one colour, the same in a row's mark, a cell and a sentence. */
const kind = {
  sync: { icon: "refresh", color: "#7c3aed" },
  demotion: { icon: "user-down", color: "#be185d" },
  reminder: { icon: "bell", color: "#0f766e" },
  ipaGroup: { icon: "users-group", color: "#7c3aed" },
  localGroup: { icon: "users-group", color: "#2563eb" },
};

const runKind = { ipaSync: kind.sync, ipaDemotion: kind.demotion, reminders: kind.reminder } as const;

/**
 * The Accounts overview on v2, an administrator's page, PORTED from the approved mockup accounts-v2-mockup v4 ("ovw";
 * styles in `overview.port.css`): one statement with the number of accounts and only the figures that need a hand,
 * then who I am here, my groups and the runs that went wrong, and beside them who changed what, as quiet sentences.
 * @k2b/ui gives the frame, the head, the menu, the buttons, avatars and icons.
 */
export default function OverviewScreen(props: OverviewScreenProps) {
  const t = useAccountsMessages();
  const o = useOverviewMessages();
  const locale = useLocale();
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const kindWord = () => (props.me.profile === "user" ? t().fullAccount : t().guestAccount);
  const providerWord = () => (props.me.provider === "ipa" ? "FreeIPA" : t().local);
  const runLabel = (run: OverviewRun["run"]) => (run === "ipaSync" ? t().ipaSync : run === "ipaDemotion" ? t().ipaDemotion : t().reminders);
  const admin = () => props.admin;
  const expiring = () => admin().expiring.freeIpa + admin().expiring.local + admin().expiring.guests;
  const nonZero = (value: number) => (value > 0 ? number(value) : "");
  const sync = () => admin().health.find((row) => row.run === "ipaSync");
  const syncFailed = () => sync()?.failed ?? 0;
  const syncLogs = () => admin().logs.find((link) => link.label === "syncLogs")?.href;
  // the sync needs a hand when it failed, or when it is set up and never ran
  const syncNeedsHand = () => syncFailed() > 0 || (sync() !== undefined && admin().lastSync === null);
  const needsHand = () => admin().openRequests > 0 || expiring() > 0 || syncNeedsHand();
  const groupWords = (group: OverviewGroup) =>
    [group.provider === "ipa" ? "FreeIPA" : t().local, group.description].filter(Boolean).join(" · ");
  // the runs that went wrong stand as rows; the others share one quiet line
  const failing = () => admin().health.filter((row) => row.failed > 0);
  const clean = () => admin().health.filter((row) => row.failed === 0);
  const cleanLine = () => {
    const names = new Intl.ListFormat(locale(), { type: "conjunction" }).format(clean().map((row) => runLabel(row.run)));
    const runs = clean().reduce((sum, row) => sum + row.runs, 0);
    return runs > 0 ? o().cleanRuns({ names, runs: number(runs) }) : o().noRunsYet({ names });
  };
  const markStyle = (sign: { color: string }) => ({ "--c": sign.color });
  const newUser = { label: t().newUser, icon: "user-plus", href: "/app/accounts/users/new" };

  return (
    <Workspace
      // no head: it only said where one is (the sidebar's row does) and held the main action, now at the sidebar's top
      sidebar={<AccountsNav active="dashboard" pendingRequests={props.pendingRequests} primary={newUser} />}
      primary={newUser}
    >
      <Pane label={t().dashboard} scrollKey="accounts-dashboard">
        {/* PORT (accounts-v2-mockup v4, "ovw"): the body is the approved mockup's markup and CSS, nearly 1:1. */}
        <Canvas label={t().dashboard} height="fill">
          <div class="ao">
            {/* one statement: how many accounts there are, then only the figures that need a hand, each with its way out */}
            <div class="ao-sum">
              <div class="ao-lead">
                <span class="ao-hero">{number(admin().accounts.total)}</span>
                <p>
                  <b>{o().accountsWord({ count: admin().accounts.total })}</b>
                  {" · "}
                  {o().sourceCounts({ freeIpa: number(admin().accounts.freeIpa), local: number(admin().accounts.local) })}
                  <Show when={!needsHand() && admin().lastSync}>
                    {(when) => (
                      <>
                        <br />
                        <span class="ao-muted">{o().lastSync({ when: when() })}</span>
                      </>
                    )}
                  </Show>
                </p>
              </div>
              <Show when={needsHand()}>
                <dl class="ao-figs">
                  <Show when={admin().openRequests > 0}>
                    <div>
                      <dt>{o().requestsFigure}</dt>
                      <dd>
                        <a href="/app/accounts/requests" class="ao-state ao-warn">
                          <span class="ao-dot" />
                          {o().waiting({ text: number(admin().openRequests) })}
                          <small>{o().review} ›</small>
                        </a>
                      </dd>
                    </div>
                  </Show>
                  <Show when={expiring() > 0}>
                    <div>
                      <dt>{o().expiringFigure}</dt>
                      <dd>
                        <span class="ao-state ao-warn">
                          <span class="ao-dot" />
                          {o().accountsCount({ count: expiring(), text: number(expiring()) })}
                        </span>
                        <small>
                          {o().expiringSplit({
                            freeIpa: nonZero(admin().expiring.freeIpa),
                            local: nonZero(admin().expiring.local),
                            guests: nonZero(admin().expiring.guests),
                          })}
                        </small>
                      </dd>
                    </div>
                  </Show>
                  <Show when={syncNeedsHand()}>
                    <div>
                      <dt>{o().syncFigure}</dt>
                      <dd>
                        <a href={syncLogs()} class="ao-state" classList={{ "ao-bad": syncFailed() > 0, "ao-warn": syncFailed() === 0 }}>
                          <span class="ao-dot" />
                          {syncFailed() > 0 ? o().errors({ count: syncFailed() }) : t().noSyncYet}
                          <Show when={admin().lastSync}>{(when) => <small>{when()}</small>}</Show>
                        </a>
                      </dd>
                    </div>
                  </Show>
                </dl>
              </Show>
            </div>
            <div class="ao-body">
              <div class="ao-main">
                <section class="ao-sec" aria-labelledby="ao-me">
                  <h3 id="ao-me">{o().yourAccount}</h3>
                  <a class="ao-row" href="/me">
                    <Avatar name={props.me.name} image={props.me.image} decorative />
                    <span class="ao-nm">{props.me.name}</span>
                    <span class="ao-meta">{`${props.me.uid} · ${kindWord()} · ${providerWord()}`}</span>
                    <span class="ao-end">
                      <Show when={props.me.expired} fallback={props.me.expires ? o().expiresOn({ when: props.me.expires }) : o().noExpiry}>
                        <span class="ao-state ao-bad">
                          <span class="ao-dot" />
                          {o().expiredOn({ when: props.me.expires ?? "" })}
                        </span>
                      </Show>
                    </span>
                  </a>
                </section>
                <section class="ao-sec" aria-labelledby="ao-groups">
                  <h3 id="ao-groups">
                    {o().yourGroups} <em>{number(props.groups.memberCount)}</em>
                    <span class="ao-links">
                      <a class="ao-lnk" href={props.groups.allHref}>
                        {t().allGroups}
                      </a>
                    </span>
                  </h3>
                  <Show when={props.myGroups.length > 0} fallback={<p class="ao-quiet">{o().noGroups}</p>}>
                    <For each={props.myGroups}>
                      {(group) => (
                        <a class="ao-row" href={group.href}>
                          <span class="ao-mark" style={markStyle(group.provider === "ipa" ? kind.ipaGroup : kind.localGroup)}>
                            <Icon name="users-group" />
                          </span>
                          <span class="ao-nm">{group.name}</span>
                          <span class="ao-meta">{groupWords(group)}</span>
                          {/* the person's role is a quiet word at the end, not a chip */}
                          <Show when={group.managed}>
                            <span class="ao-end">{o().youManage}</span>
                          </Show>
                        </a>
                      )}
                    </For>
                  </Show>
                </section>
                <section class="ao-sec" aria-labelledby="ao-runs">
                  <h3 id="ao-runs">
                    {t().runHealth}
                    <span class="ao-links">
                      {/* the logs, which stood in the head before */}
                      <Menu
                        variant="ghost"
                        icon="file-text"
                        items={admin().logs.map((link) => ({ label: t()[link.label], href: link.href }))}
                      >
                        {o().logs}
                      </Menu>
                      <a class="ao-lnk" href="/admin/signin/operations">
                        {t().operations}
                      </a>
                      <a class="ao-lnk" href="/admin/signin">
                        {t().settings}
                      </a>
                    </span>
                  </h3>
                  <For each={failing()}>
                    {(row) => (
                      <div class="ao-row">
                        <span class="ao-mark" style={markStyle(runKind[row.run])}>
                          <Icon name={runKind[row.run].icon} />
                        </span>
                        <span class="ao-nm">{runLabel(row.run)}</span>
                        <span class="ao-meta">
                          {[row.run === "ipaSync" ? admin().lastSync : null, o().runsOk({ ok: row.runs - row.failed, runs: row.runs })]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                        <span class="ao-end">
                          <span class="ao-state ao-bad">
                            <span class="ao-dot" />
                            {o().failedRuns({ count: row.failed })}
                          </span>
                        </span>
                      </div>
                    )}
                  </For>
                  <Show when={clean().length > 0}>
                    <p class="ao-quiet">{cleanLine()}</p>
                  </Show>
                </section>
              </div>
              <aside class="ao-side" aria-labelledby="ao-activity">
                <section class="ao-sec">
                  <h3 id="ao-activity">
                    {o().activity}
                    <span class="ao-links">
                      <a class="ao-lnk" href="/app/accounts/activity">
                        {o().allActivity}
                      </a>
                    </span>
                  </h3>
                  <Show when={admin().activity} fallback={<p class="ao-quiet">{o().activityFailed}</p>}>
                    {(rows) => (
                      <Show when={rows().length > 0} fallback={<p class="ao-quiet">{t().noAuditEvents}</p>}>
                        <ul class="ao-tl">
                          <For each={rows()}>
                            {(row) => {
                              // a quiet sentence: names strong, no marks or pills; the whole sentence opens the changed thing
                              const body = (
                                <>
                                  <Avatar
                                    {...(row.actor.userId
                                      ? { name: row.actor.label }
                                      : { name: row.actor.label, initials: "S", color: "#475569" })}
                                    decorative
                                  />
                                  <div>
                                    <p>
                                      <b>{row.actor.label}</b> {row.action.label}
                                      <Show when={row.target.label !== "–"}>
                                        {" · "}
                                        <b>{row.target.label}</b>
                                      </Show>
                                      <Show when={row.outcome !== "allowed"}>
                                        {" · "}
                                        <span classList={{ "ao-warn": row.outcome === "denied", "ao-bad": row.outcome !== "denied" }}>
                                          {row.outcome === "denied" ? t().denied : t().failed}
                                        </span>
                                      </Show>
                                    </p>
                                    <small>{`${row.day}, ${row.time}`}</small>
                                  </div>
                                </>
                              );
                              return (
                                <li>
                                  <Show when={row.target.href} fallback={<div class="ao-tli">{body}</div>}>
                                    {(href) => (
                                      <a class="ao-tli" href={href()}>
                                        {body}
                                      </a>
                                    )}
                                  </Show>
                                </li>
                              );
                            }}
                          </For>
                        </ul>
                      </Show>
                    )}
                  </Show>
                </section>
              </aside>
            </div>
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  );
}
