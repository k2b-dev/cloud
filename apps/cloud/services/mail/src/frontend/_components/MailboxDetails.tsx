import { PermissionEditor } from "@k2b/cloud/access/v2";
import { type DateContext, dates } from "@k2b/stdlib";
import { CopyButton, DescriptionList, StatusBadge, type StatusTone, useLocale } from "@k2b/ui";
import { Button, Canvas, Empty, Illustration, List, Row, Section, Text } from "@k2b/ui/v2";
import { createMemo, For, Show } from "solid-js";
import type { Mailbox, MailboxHealth, SenderIdentity } from "../../contracts";
import type { MailboxDetails } from "../../service/mailbox-details";
import { mailMailboxDetailsMessages } from "./mail-mailbox-details-messages";
import { mailSettingsMessages } from "./mail-settings-messages";
import { mailboxAccessLevels } from "./mailbox-access-levels";

export type MailboxDetailsProps = {
  mailbox: Pick<Mailbox, "name" | "description" | "health" | "healthReason">;
  identities: readonly SenderIdentity[];
  folderCount: number;
  details: MailboxDetails;
  dateConfig: DateContext;
};

type MailboxAddress = { address: string; names: string[]; receiving: boolean; defaultSender: boolean };

/**
 * One row per address, compared without case: the receiving address first, then each address Mail can send from
 * once. An identity sends only once it is verified.
 */
export const mailboxAddresses = (account: MailboxDetails["account"], identities: readonly SenderIdentity[]): MailboxAddress[] => {
  const byAddress = new Map<string, MailboxAddress>();
  const entry = (address: string) => {
    const key = address.toLowerCase();
    const current = byAddress.get(key) ?? { address, names: [], receiving: false, defaultSender: false };
    byAddress.set(key, current);
    return current;
  };
  if (account) entry(account.email).receiving = true;
  for (const identity of identities) {
    if (identity.status !== "verified") continue;
    const current = entry(identity.fromAddress);
    if (identity.displayName && !current.names.includes(identity.displayName)) current.names.push(identity.displayName);
    current.defaultSender ||= identity.isDefault;
  }
  return [...byAddress.values()];
};

/**
 * What everyone who can read the mailbox may know about it: its addresses, how it is connected, and who has which
 * access. It changes nothing; managers continue to the access settings.
 */
export function MailboxDetails(
  props: MailboxDetailsProps & {
    manageAccess: (from: HTMLElement) => void;
    manageLinks: (from: HTMLElement) => void;
    showStatus: (from: HTMLElement) => void;
    canAdmin: boolean;
  },
) {
  const locale = useLocale();
  const t = createMemo(() => mailMailboxDetailsMessages.resolve([locale()]).t);
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  const addresses = createMemo(() => mailboxAddresses(props.details.account, props.identities));
  // A short state rather than the workspace banner's request, which only managers can act on.
  const connection = createMemo((): { tone: StatusTone; label: string } => {
    const health: Record<MailboxHealth, { tone: StatusTone; label: string }> = {
      active: { tone: "ok", label: t().connected },
      paused: { tone: "warning", label: t().paused },
      // The latest attempt failed; Mail keeps retrying on its own.
      degraded: { tone: "warning", label: t().couldNotSynchronize },
      auth_required: { tone: "warning", label: t().signInRequired },
      connection_required: { tone: "warning", label: t().notConnected },
      disconnected: { tone: "warning", label: t().notConnected },
      verifying: { tone: "info", label: t().checking },
      bootstrapping: { tone: "info", label: t().settingUp },
      reconnecting: { tone: "info", label: t().reconnecting },
    };
    return health[props.mailbox.health];
  });
  const lastSync = () => props.details.lastSyncAt;
  // The access resolved with the details, not the page's: a change made while the page stayed open shows here.
  const permission = () => props.details.permission;
  const permissionLabel = () => ({ read: t().view, write: t().edit, admin: t().manage })[permission()];
  // The editor only shows entries here; it never calls these.
  const readOnly = () => Promise.reject(new Error("read-only"));

  return (
    <>
      <Section title={messages().detailsHeading} summary={messages().detailsHelp}>
        <List flush>
          <Row icon="mail" lines={[props.mailbox.name, props.details.account?.email ?? props.mailbox.description ?? t().noAddresses]} />
          <Row
            icon="heartbeat"
            lines={[t().connection, connection().label]}
            end={
              props.canAdmin && permission() === "admin" ? (
                <Button onClick={(event) => props.showStatus(event.currentTarget)}>{messages().showStatus}</Button>
              ) : undefined
            }
          />
          <Show when={props.canAdmin && permission() === "admin"}>
            <Row
              icon="link"
              lines={[
                messages().publicLinksHeading,
                props.details.activeLinks === undefined
                  ? messages().sharedLinks
                  : messages().activeLinks({ count: props.details.activeLinks }),
              ]}
              end={<Button onClick={(event) => props.manageLinks(event.currentTarget)}>{messages().manageLinks}</Button>}
            />
          </Show>
        </List>
        <Show when={props.mailbox.description}>{(description) => <Text muted>{description()}</Text>}</Show>
      </Section>
      <Section title={t().addresses} summary={t().addressesDescription}>
        <Show
          when={addresses().length > 0}
          fallback={
            <Empty
              illustration={<Illustration name="welcome" />}
              title={t().noAddressesTitle}
              titleLevel={4}
              text={t().noAddressesDescription}
            />
          }
        >
          <Canvas label={t().addresses}>
            <ul class="flex flex-col gap-1" data-mailbox-addresses>
              <For each={addresses()}>
                {(entry) => {
                  const facts = () =>
                    [entry.names.join(", "), entry.receiving ? t().receivingAddress : "", entry.defaultSender ? t().defaultSender : ""]
                      .filter(Boolean)
                      .join(" · ");
                  return (
                    <li class="flex min-w-0 items-center gap-2">
                      <div class="flex min-w-0 flex-1 flex-col">
                        {/* An address is read and compared whole, so it wraps instead of being cut off. */}
                        <span class="text-sm [overflow-wrap:anywhere]">{entry.address}</span>
                        <Show when={facts()}>
                          <span class="text-xs text-dimmed">{facts()}</span>
                        </Show>
                      </div>
                      <CopyButton class="shrink-0" text={entry.address} label={t().copyAddress({ address: entry.address })} iconOnly />
                    </li>
                  );
                }}
              </For>
            </ul>
          </Canvas>
        </Show>
      </Section>
      <Section title={t().mailbox}>
        <Canvas label={t().mailbox}>
          <DescriptionList
            layout="compact"
            items={[
              { term: t().yourAccess, description: permissionLabel() },
              {
                term: t().connection,
                description: <StatusBadge variant="dot" tone={connection().tone} label={connection().label} />,
              },
              ...(props.details.account ? [{ term: t().server, description: props.details.account.server }] : []),
              {
                term: t().lastSync,
                description: lastSync() ? (
                  <time dateTime={lastSync()!} title={dates.formatDateTime(lastSync()!, props.dateConfig)}>
                    {dates.formatDateTimeRelative(lastSync()!, props.dateConfig)}
                  </time>
                ) : (
                  t().notSyncedYet
                ),
              },
              { term: t().folders, description: <span class="tabular-nums">{props.folderCount}</span> },
            ]}
          />
        </Canvas>
      </Section>
      <Section title={t().access} summary={t().accessDescription}>
        <Show when={props.canAdmin && permission() === "admin"}>
          <Button icon="shield" onClick={(event) => props.manageAccess(event.currentTarget)}>
            {t().manageAccess}
          </Button>
        </Show>
        <PermissionEditor
          initialEntries={props.details.access}
          allowedLevels={mailboxAccessLevels(locale())}
          canEdit={false}
          grantAccess={readOnly}
          updateAccess={readOnly}
          revokeAccess={readOnly}
        />
        <Show when={props.details.hiddenAccessCount > 0}>
          <Text muted>{t().hiddenAccess({ count: props.details.hiddenAccessCount })}</Text>
        </Show>
      </Section>
    </>
  );
}
