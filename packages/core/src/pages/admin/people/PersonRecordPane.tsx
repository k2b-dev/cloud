import type { PersonRecord } from "@k2b/cloud/contracts";
import { groupDisplayName } from "@k2b/cloud/shared";
import { dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Button, Canvas, Failed, Icon, Notice, Pane, RecordHead, type RecordNote, useToast } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { GroupSign } from "../groups/groups.port";
import { groupsHref } from "../groups/query";
import { peopleMessages } from "./messages";
import { AGENT_COLOR, avatarOf, kindWord } from "./people.port";
import { Line, Lines, None, Pairs, Sec } from "./record.port";
import { type Clock, lastDayText, needNotice, seenWords, usedWords } from "./words";

export type PersonDevice = { id: string; name: string; createdAt: string; lastUsedAt: string | null };
export type PersonKey = {
  id: string;
  name: string;
  prefix: string;
  modelsOnly: boolean;
  lastUsedAt: string | null;
  expiresAt: string | null;
};

/** The account open beside the list, with what it signs in with; a part that could not be read is null. */
export type OpenPerson = {
  id: string;
  /** Null: there is no such account, or (`failed`) it could not be read. */
  record: PersonRecord | null;
  failed: boolean;
  /** Devices that confirm a sign-in, and phones and tablets with the Cloud app. */
  confirming: PersonDevice[] | null;
  phones: PersonDevice[] | null;
  keys: { items: PersonKey[]; total: number } | null;
};

/** An open account: its head with what needs doing, the groups it stands in, what it signs in with, and its facts. */
export default function PersonRecordPane(props: { open: OpenPerson; clock: Clock; back: string }) {
  const locale = useLocale();
  const t = () => peopleMessages.resolve([locale()]).t;
  const toast = useToast();
  return (
    <Show
      when={props.open.record}
      fallback={
        <Pane detail label={t().people} back={{ label: t().people, href: props.back }}>
          <Show when={props.open.failed} fallback={<Notice tone="warn">{t().personMissing}</Notice>}>
            <Failed text={t().personFailed} onRetry={() => location.reload()} />
          </Show>
        </Pane>
      }
    >
      {(record) => {
        const core = () => record().source === "core";
        const agent = () => record().kind === "agent";
        const state = () =>
          record().locked
            ? { label: t().state, value: t().locked, status: "ok" as const }
            : !agent() && !record().lastSeen
              ? { label: t().state, value: t().invited, status: "warn" as const }
              : { label: t().state, value: t().active, status: "ok" as const };
        const admin = () =>
          core() ? (record().admin ? t().yes : t().no) : record().admin ? t().adminFromFreeIpa : t().notAdminFromFreeIpa;
        /** The one thing to know first: what ends, a lock, what else needs an administrator, or who decides about it. */
        const note = (): RecordNote | undefined => {
          const need = needNotice(record(), t(), props.clock);
          if (need && record().need?.reason === "ends") return need;
          if (record().locked)
            return {
              tone: "note",
              icon: "lock",
              title: record().lockedAt ? t().lockedSince({ day: dayOf(record().lockedAt!, props.clock) }) : t().lockedTitle,
              text: agent() ? t().lockedAgentText : t().lockedText,
            };
          if (need) return need;
          return core() ? undefined : { tone: "note", icon: "building-fortress", title: t().freeIpaTitle, text: t().freeIpaText };
        };
        const copied = (value: string) =>
          void navigator.clipboard.writeText(value).then(
            () => toast(t().copied),
            () => toast(t().notCopied, { status: "bad" }),
          );
        return (
          <Pane
            detail
            label={record().name}
            back={{ label: t().people, href: props.back }}
            head={
              <RecordHead
                name={record().name}
                wrap
                meta={[record().mail, kindWord(record(), t()), core() ? "" : "FreeIPA"].filter(Boolean).join(" · ")}
                {...(agent()
                  ? { mark: { icon: "robot", color: AGENT_COLOR, image: avatarOf(record()) } }
                  : { avatar: { name: record().name, image: avatarOf(record()) } })}
                facts={[
                  state(),
                  { label: t().lastSeen, value: seenWords(record().lastSeen, t(), props.clock) },
                  ...(agent()
                    ? [{ label: t().keys, value: props.open.keys ? String(props.open.keys.total) : "–" }]
                    : [
                        {
                          label: core() ? t().ends : t().endsInFreeIpa,
                          value: record().expires ? lastDayText(record().expires!, props.clock) : t().noEnd,
                        },
                        ...(record().kind === "person" ? [{ label: t().administrator, value: admin() }] : []),
                      ]),
                ]}
                note={note()}
                actions={
                  <>
                    <Show when={!core()}>
                      <Button icon="arrow-up-right" href={`/app/accounts/users/${record().id}`}>
                        {t().openInFreeIpa}
                      </Button>
                    </Show>
                    <Button variant="ghost" icon="x" label={t().close} href={props.back} closes />
                  </>
                }
              />
            }
          >
            <Canvas label={record().name} height="fill">
              <div class="pl pl-record-page" data-port="">
                <div class="pl-dcols" data-port="">
                  <div>
                    <Show when={agent()}>
                      <Keys open={props.open} clock={props.clock} agent />
                    </Show>
                    <Groups record={record()} />
                    <Show when={!agent()}>
                      <SignIn open={props.open} record={record()} clock={props.clock} />
                      <Show when={!props.open.keys || props.open.keys.total > 0}>
                        <Keys open={props.open} clock={props.clock} />
                      </Show>
                    </Show>
                  </div>
                  <aside class="pl-ctx" aria-label={t().facts}>
                    <Sec title={t().facts}>
                      <Pairs
                        copyLabel={(label) => t().copy({ label })}
                        onCopy={copied}
                        items={[
                          ...(record().handle ? [{ label: t().handle, value: record().handle!, copy: record().handle! }] : []),
                          // the first two parts tell accounts apart; copying takes the whole of it
                          { label: t().accountId, value: record().id.slice(0, 13), copy: record().id, mono: true },
                          { label: t().createdOn, value: dayOf(record().createdAt, props.clock) },
                          { label: t().source, value: core() ? "Core" : "FreeIPA" },
                        ]}
                      />
                    </Sec>
                  </aside>
                </div>
              </div>
            </Canvas>
          </Pane>
        );
      }}
    </Show>
  );
}

const dayOf = (iso: string, clock: Clock) => dates.formatDate(iso, { locale: clock.locale, timeZone: clock.timeZone, style: "numeric" });

const Groups = (props: { record: PersonRecord }) => {
  const locale = useLocale();
  const t = () => peopleMessages.resolve([locale()]).t;
  const count = () => props.record.groups.length + props.record.inherited.length;
  return (
    <Sec title={t().groups} count={count() ? new Intl.NumberFormat(locale()).format(count()) : undefined}>
      <Show when={count() > 0} fallback={<None>{t().inNoGroup}</None>}>
        <Lines>
          <For each={props.record.groups}>
            {(group) => (
              <Line
                lead={<GroupSign name={group.name} />}
                name={groupDisplayName(group.name, locale())}
                href={groupsHref("", group.id)}
                meta={group.source === "freeipa" ? "FreeIPA" : group.manages ? t().managesGroup : (group.description ?? undefined)}
              />
            )}
          </For>
          <For each={props.record.inherited}>
            {(group) => (
              <Line
                lead={<GroupSign name={group.name} />}
                name={groupDisplayName(group.name, locale())}
                href={groupsHref("", group.id)}
                meta={t().through({ groups: group.via.map((name) => groupDisplayName(name, locale())).join(", ") })}
              />
            )}
          </For>
        </Lines>
      </Show>
    </Sec>
  );
};

const SignIn = (props: { open: OpenPerson; record: PersonRecord; clock: Clock }) => {
  const locale = useLocale();
  const t = () => peopleMessages.resolve([locale()]).t;
  const passkeys = () => props.record.passkeys;
  const nothing = () => passkeys().count === 0 && props.open.confirming?.length === 0 && props.open.phones?.length === 0;
  const device = (icon: string, does: string) => (entry: PersonDevice) => (
    <Line
      lead={<Icon name={icon} />}
      name={entry.name}
      meta={`${does} · ${t().pairedOn({ day: dayOf(entry.createdAt, props.clock) })}`}
      when={seenWords(entry.lastUsedAt, t(), props.clock)}
    />
  );
  return (
    <Sec title={t().signIn}>
      <Show
        when={!nothing()}
        fallback={
          <None>{props.record.lastSeen ? t().noDevices : t().neverSignedIn({ day: dayOf(props.record.createdAt, props.clock) })}</None>
        }
      >
        <Lines>
          <Show when={passkeys().count > 0}>
            <Line
              lead={<Icon name="fingerprint" />}
              name={t().passkeyCount({ count: passkeys().count })}
              meta={passkeys().lastUsedAt ? t().lastUsed({ when: usedWords(passkeys().lastUsedAt!, t(), props.clock) }) : undefined}
            />
          </Show>
          <For each={props.open.confirming ?? []}>{device("device-mobile", t().confirms)}</For>
          <For each={props.open.phones ?? []}>
            {(entry) => device(/tablet|ipad/i.test(entry.name) ? "device-tablet" : "device-mobile", t().cloudApp)(entry)}
          </For>
        </Lines>
      </Show>
      <Show when={props.open.confirming === null || props.open.phones === null}>
        <Failed text={t().devicesFailed} onRetry={() => location.reload()} />
      </Show>
    </Sec>
  );
};

const Keys = (props: { open: OpenPerson; clock: Clock; agent?: boolean }) => {
  const locale = useLocale();
  const t = () => peopleMessages.resolve([locale()]).t;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const ending = (key: PersonKey) => {
    if (!key.expiresAt) return undefined;
    const day = dayOf(key.expiresAt, props.clock);
    return Date.parse(key.expiresAt) <= Date.parse(props.clock.now) ? t().keyEnded({ day }) : t().keyEndsOn({ day });
  };
  return (
    <Sec title={t().keys} count={props.open.keys?.total ? number(props.open.keys.total) : undefined}>
      <Show when={props.open.keys} fallback={<Failed text={t().keysFailed} onRetry={() => location.reload()} />}>
        {(keys) => (
          <Show when={keys().total > 0} fallback={<None>{t().noKeys}</None>}>
            <Lines>
              <For each={keys().items}>
                {(key) => (
                  <Line
                    lead={<Icon name="key" />}
                    name={key.name}
                    meta={[key.prefix, key.modelsOnly ? t().modelsOnly : t().fullAccess, ending(key)].filter(Boolean).join(" · ")}
                    when={seenWords(key.lastUsedAt, t(), props.clock)}
                  />
                )}
              </For>
            </Lines>
            <Show when={keys().total > keys().items.length}>
              <None>{t().moreCount({ count: number(keys().total - keys().items.length) })}</None>
            </Show>
          </Show>
        )}
      </Show>
    </Sec>
  );
};
