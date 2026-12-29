import { type ApiKeyState, type PersonRecord, PersonRecordSchema } from "@k2b/cloud/contracts";
import { apiKeyStateMark, groupDisplayName } from "@k2b/cloud/shared";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import {
  Button,
  Canvas,
  DangerZone,
  Dialog,
  Empty,
  Failed,
  Icon,
  Illustration,
  Menu,
  Pane,
  RecordHead,
  type RecordNote,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { AddEntriesDialog, addEntry, removeEntry, searchEntries } from "../groups/group-deeds";
import { GroupSign } from "../groups/groups.port";
import { groupsMessages } from "../groups/messages";
import { groupsHref } from "../groups/query";
import { peopleMessages } from "./messages";
import { avatarOf, kindWord, SERVICE_ACCOUNT_COLOR } from "./people.port";
import { type DefaultDays, EditPersonDialog, ExtendDialog, personDeed, TokenDialog } from "./person-deeds";
import { Line, Lines, More, Pairs, Sec } from "./record.port";
import { type Clock, dayIn, lastDayText, needNotice, seenWords, usedWords } from "./words";

export type PersonDevice = { id: string; name: string; createdAt: string; lastUsedAt: string | null };
export type PersonKey = {
  id: string;
  name: string;
  /** The name of the account that the key signs in as. */
  account: string;
  /** Whether the key works, and what stops it. */
  state: ApiKeyState;
  prefix: string;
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
export default function PersonRecordPane(props: {
  open: OpenPerson;
  clock: Clock;
  defaultDays: DefaultDays;
  back: string;
  /** Something about the account changed: the list beside it reads its rows again. */
  onChanged?: () => void;
}) {
  const locale = useLocale();
  const t = () => peopleMessages.resolve([locale()]).t;
  const toast = useToast();
  const [dialog, setDialog] = createSignal<"edit" | "extend" | "groups" | null>(null);
  const [token, setToken] = createSignal<string | null>(null);
  // the account as the server last said it; a deed reads it again, so scroll and focus stay where they are
  const [open, setOpen] = createSignal<OpenPerson>(props.open);
  const reread = async () => {
    const answer = await personDeed<unknown>("GET", `/${props.open.id}`, undefined, t().notDone);
    const record = answer.ok ? PersonRecordSchema.safeParse(answer.data) : null;
    if (record?.success) setOpen((now) => ({ ...now, record: record.data }));
    else toast(t().notRead, { status: "bad" });
    props.onChanged?.();
  };
  const changed = (count: number | boolean) => {
    setDialog(null);
    if (count) void reread();
  };
  const deviceGone = (kind: "confirming" | "app", id: string) =>
    setOpen((now) =>
      kind === "app"
        ? { ...now, phones: now.phones?.filter((device) => device.id !== id) ?? null }
        : { ...now, confirming: now.confirming?.filter((device) => device.id !== id) ?? null },
    );
  const refused = (text: string) => toast(text, { status: "bad" });
  return (
    <Show
      when={open().record}
      fallback={
        <Pane detail label={t().people} back={{ label: t().people, href: props.back }}>
          <Show when={open().failed} fallback={<Empty illustration={<Illustration name="missing" />} text={t().personMissing} />}>
            <Failed text={t().personFailed} onRetry={() => void refreshCurrentPath()} />
          </Show>
        </Pane>
      }
    >
      {(record) => {
        const core = () => record().source === "core";
        const serviceAccount = () => record().kind === "service_account";
        const state = () =>
          record().locked
            ? { label: t().state, value: t().locked, status: "ok" as const }
            : !serviceAccount() && !record().lastSeen
              ? { label: t().state, value: t().invited, status: "warn" as const }
              : { label: t().state, value: t().active, status: "ok" as const };
        const admin = () =>
          core() ? (record().admin ? t().yes : t().no) : record().admin ? t().adminFromFreeIpa : t().notAdminFromFreeIpa;
        /** The one thing to know first: what ends, a lock, what else needs an administrator, or who decides about it. */
        const note = (): RecordNote | undefined => {
          const need = needNotice(record(), t(), props.clock);
          if (need && record().need?.reason === "ends")
            return { ...need, action: core() ? { label: t().extend, onClick: () => setDialog("extend") } : undefined };
          if (record().locked)
            return {
              tone: "note",
              icon: "lock",
              title: record().lockedAt ? t().lockedSince({ day: dayOf(record().lockedAt!, props.clock) }) : t().lockedTitle,
              text: serviceAccount() ? t().lockedServiceAccountText : t().lockedText,
            };
          if (need) return need;
          return core() ? undefined : { tone: "note", icon: "building-fortress", title: t().freeIpaTitle, text: t().freeIpaText };
        };
        const copied = async (value: string) => {
          try {
            await navigator.clipboard.writeText(value);
            toast(t().copied, { status: "ok" });
          } catch {
            toast(t().notCopied, { status: "bad" });
          }
        };
        return (
          <Pane
            detail
            headScrolls
            label={record().name}
            back={{ label: t().people, href: props.back }}
            head={
              <RecordHead
                name={record().name}
                wrap
                meta={[record().mail, kindWord(record(), t()), core() ? "" : "FreeIPA"].filter(Boolean).join(" · ")}
                {...(serviceAccount()
                  ? { mark: { icon: "robot", color: SERVICE_ACCOUNT_COLOR, image: avatarOf(record()) } }
                  : { avatar: { name: record().name, image: avatarOf(record()) } })}
                facts={[
                  state(),
                  { label: t().lastSeen, value: seenWords(record().lastSeen, t(), props.clock) },
                  ...(serviceAccount()
                    ? [{ label: t().keys, value: open().keys ? String(open().keys!.total) : "–" }]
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
                    <Show when={core() && !serviceAccount()}>
                      <Button icon="pencil" onClick={() => setDialog("edit")}>
                        {t().edit}
                      </Button>
                      <Menu
                        label={t().moreActions}
                        items={[
                          {
                            label: t().createToken,
                            icon: "ticket",
                            onClick: async () => {
                              const answer = await personDeed<{ magicLink: string }>(
                                "POST",
                                `/${record().id}/login-token`,
                                undefined,
                                t().notDone,
                              );
                              if (answer.ok) setToken(answer.data.magicLink);
                              else refused(answer.message);
                            },
                          },
                        ]}
                      />
                    </Show>
                    <Button variant="ghost" icon="x" label={t().close} href={props.back} closes />
                  </>
                }
              />
            }
          >
            <Canvas label={record().name}>
              <div class="pl" data-port="">
                <div class="pl-dcols" data-port="">
                  <div>
                    <Show when={serviceAccount()}>
                      <Keys open={open()} clock={props.clock} />
                    </Show>
                    <Groups record={record()} add={() => setDialog("groups")} refused={refused} changed={() => void reread()} />
                    <Show when={!serviceAccount()}>
                      <SignIn
                        open={open()}
                        record={record()}
                        clock={props.clock}
                        refused={refused}
                        sent={() => toast(t().linkSent)}
                        gone={deviceGone}
                      />
                      <Show when={!open().keys || open().keys!.total > 0}>
                        <Keys open={open()} clock={props.clock} />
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
                    <Show when={core() && !serviceAccount()}>
                      <Sec title={t().endAccount}>
                        <DangerZone
                          label={t().endAccount}
                          items={[
                            {
                              title: t().deleteAccount,
                              text: t().deleteText,
                              action: {
                                label: t().deleteAccount,
                                onClick: async () => {
                                  const agreed = await Dialog.confirm({
                                    title: t().deleteQuestion({ name: record().name }),
                                    description: t().deleteConsequences({ groups: record().groups.length }),
                                    confirm: t().deleteForGood,
                                    cancel: t().cancel,
                                    danger: true,
                                  });
                                  if (!agreed) return;
                                  const answer = await personDeed("DELETE", `/${record().id}`, undefined, t().notDone);
                                  if (answer.ok) void swapPage(props.back);
                                  else refused(answer.message);
                                },
                              },
                            },
                          ]}
                        />
                      </Sec>
                    </Show>
                  </aside>
                </div>
              </div>
            </Canvas>
            <Switch>
              <Match when={dialog() === "edit"}>
                <EditPersonDialog
                  t={t()}
                  record={record()}
                  defaultDays={props.defaultDays}
                  timeZone={props.clock.timeZone}
                  close={changed}
                />
              </Match>
              <Match when={dialog() === "extend"}>
                <ExtendDialog
                  t={t()}
                  record={record()}
                  timeZone={props.clock.timeZone}
                  today={dayIn(props.clock.now, props.clock.timeZone)}
                  close={changed}
                />
              </Match>
              <Match when={dialog() === "groups"}>
                <AddEntriesDialog
                  t={groupsMessages.resolve([locale()]).t}
                  title={t().addToGroups({ name: record().name })}
                  lookup={t().groups}
                  placeholder={t().findGroup}
                  load={searchEntries(["group"], groupsMessages.resolve([locale()]).t, locale())}
                  add={(group) => addEntry(group.id, "members", { type: serviceAccount() ? "service_account" : "user", id: record().id })}
                  close={changed}
                />
              </Match>
            </Switch>
            <Show when={token()}>
              {(link) => <TokenDialog t={t()} name={record().name} link={link()} onCopy={copied} close={() => setToken(null)} />}
            </Show>
          </Pane>
        );
      }}
    </Show>
  );
}

const dayOf = (iso: string, clock: Clock) => dates.formatDate(iso, { locale: clock.locale, timeZone: clock.timeZone, style: "numeric" });

const Groups = (props: { record: PersonRecord; add: () => void; refused: (text: string) => void; changed: () => void }) => {
  const locale = useLocale();
  const t = () => peopleMessages.resolve([locale()]).t;
  const count = () => props.record.groups.length + props.record.inherited.length;
  const me = () => ({
    type: props.record.kind === "service_account" ? ("service_account" as const) : ("user" as const),
    id: props.record.id,
  });
  const directGroups = createMemo(() => new Map(props.record.groups.map((group) => [group.name, group])));
  const viaNames = (via: PersonRecord["inherited"][number]["via"]) => {
    const shown = via.map((name) => ({ name, label: groupDisplayName(directGroups().get(name) ?? name, locale()) }));
    const collator = new Intl.Collator(locale(), { sensitivity: "variant" });
    const ordered = [...shown].sort((a, b) => collator.compare(a.label, b.label));
    const repeated = new Set<string>();
    for (const [index, group] of ordered.entries()) {
      const previous = ordered[index - 1];
      if (previous && collator.compare(previous.label, group.label) === 0) {
        repeated.add(previous.label);
        repeated.add(group.label);
      }
    }
    return shown.map((group) => (repeated.has(group.label) ? `${group.label} (${group.name})` : group.label)).join(", ");
  };
  return (
    <Sec
      title={t().groups}
      count={count() ? new Intl.NumberFormat(locale()).format(count()) : undefined}
      deed={
        <Button variant="text" icon="plus" onClick={props.add}>
          {t().addToGroup}
        </Button>
      }
    >
      <Show when={count() > 0} fallback={<Empty quiet text={t().inNoGroup} />}>
        <Lines>
          <For each={props.record.groups}>
            {(group) => (
              <Line
                lead={<GroupSign name={group.name} />}
                name={groupDisplayName(group, locale())}
                href={groupsHref("", group.id)}
                meta={group.source === "freeipa" ? "FreeIPA" : group.manages ? t().managesGroup : (group.description ?? undefined)}
                deed={
                  group.source === "core" ? (
                    <Button
                      danger
                      variant="ghost"
                      icon="x"
                      label={t().removeLabel({ name: groupDisplayName(group, locale()) })}
                      onClick={async () => {
                        const agreed = await Dialog.confirm({
                          title: t().removeFromGroup({ name: props.record.name, group: groupDisplayName(group, locale()) }),
                          description: t().removeFromGroupText,
                          confirm: t().remove,
                          cancel: t().cancel,
                          danger: true,
                        });
                        if (!agreed) return;
                        const result = await removeEntry(group.id, "members", me());
                        if (result.ok) props.changed();
                        else props.refused(result.message);
                      }}
                    />
                  ) : undefined
                }
              />
            )}
          </For>
          <For each={props.record.inherited}>
            {(group) => (
              <Line
                lead={<GroupSign name={group.name} />}
                name={groupDisplayName(group, locale())}
                href={groupsHref("", group.id)}
                meta={t().through({ groups: viaNames(group.via) })}
              />
            )}
          </For>
        </Lines>
      </Show>
    </Sec>
  );
};

const SignIn = (props: {
  open: OpenPerson;
  record: PersonRecord;
  clock: Clock;
  refused: (text: string) => void;
  sent: () => void;
  gone: (kind: "confirming" | "app", id: string) => void;
}) => {
  const locale = useLocale();
  const t = () => peopleMessages.resolve([locale()]).t;
  const passkeys = () => props.record.passkeys;
  const nothing = () => passkeys().count === 0 && props.open.confirming?.length === 0 && props.open.phones?.length === 0;
  const device = (icon: string, does: string, kind: "confirming" | "app") => (entry: PersonDevice) => (
    <Line
      lead={<Icon name={icon} />}
      name={entry.name}
      meta={`${does} · ${t().pairedOn({ day: dayOf(entry.createdAt, props.clock) })}`}
      when={seenWords(entry.lastUsedAt, t(), props.clock)}
      deed={
        <Button
          danger
          variant="ghost"
          icon="x"
          label={t().removeLabel({ name: entry.name })}
          onClick={async () => {
            const agreed = await Dialog.confirm({
              title: t().removeDevice({ name: entry.name }),
              description: t().removeDeviceText,
              confirm: t().remove,
              cancel: t().cancel,
              danger: true,
            });
            if (!agreed) return;
            const answer = await personDeed("DELETE", `/${props.record.id}/devices/${kind}/${entry.id}`, undefined, t().notDone);
            if (answer.ok) props.gone(kind, entry.id);
            else props.refused(answer.message);
          }}
        />
      }
    />
  );
  const linkable = () => props.record.source === "core" && !props.record.locked && Boolean(props.record.mail);
  return (
    <Sec
      title={t().signIn}
      deed={
        linkable() ? (
          <Button
            variant="text"
            icon="mail-forward"
            onClick={async () => {
              const answer = await personDeed("POST", `/${props.record.id}/login-link`, undefined, t().notDone);
              if (answer.ok) props.sent();
              else props.refused(answer.message);
            }}
          >
            {t().sendLink}
          </Button>
        ) : undefined
      }
    >
      <Show
        when={!nothing()}
        fallback={
          <Empty
            quiet
            text={props.record.lastSeen ? t().noDevices : t().neverSignedIn({ day: dayOf(props.record.createdAt, props.clock) })}
          />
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
          <For each={props.open.confirming ?? []}>{device("device-mobile", t().confirms, "confirming")}</For>
          <For each={props.open.phones ?? []}>
            {(entry) => device(/tablet|ipad/i.test(entry.name) ? "device-tablet" : "device-mobile", t().cloudApp, "app")(entry)}
          </For>
        </Lines>
      </Show>
      <Show when={props.open.confirming === null || props.open.phones === null}>
        <Failed text={t().devicesFailed} onRetry={() => void refreshCurrentPath()} />
      </Show>
    </Sec>
  );
};

/** What stops a key, with the mark that the list gives a state. */
const KeyStateWord = (props: { state: ApiKeyState }) => {
  const locale = useLocale();
  const mark = () => apiKeyStateMark(props.state, locale());
  return (
    <span class="pl-st" data-tone={mark().status}>
      {mark().label}
    </span>
  );
};

const Keys = (props: { open: OpenPerson; clock: Clock }) => {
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
      <Show when={props.open.keys} fallback={<Failed text={t().keysFailed} onRetry={() => void refreshCurrentPath()} />}>
        {(keys) => (
          <Show when={keys().total > 0} fallback={<Empty quiet text={t().noKeys} />}>
            <Lines>
              <For each={keys().items}>
                {(key) => (
                  <Line
                    lead={<Icon name={key.state === "active" ? "key" : "key-off"} />}
                    name={key.name}
                    // on the record of a service account it is the account of every key
                    meta={[
                      props.open.record?.kind === "service_account" ? "" : `${t().serviceAccount} ${key.account}`,
                      key.prefix,
                      ending(key),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    when={seenWords(key.lastUsedAt, t(), props.clock)}
                    deed={
                      <Show when={key.state !== "active"}>
                        <KeyStateWord state={key.state} />
                      </Show>
                    }
                  />
                )}
              </For>
            </Lines>
            <Show when={keys().total > keys().items.length}>
              <More>{t().moreCount({ count: number(keys().total - keys().items.length) })}</More>
            </Show>
          </Show>
        )}
      </Show>
    </Sec>
  );
};
