import { coreClient } from "@k2b/cloud/clients/core";
import { AdminApiKeySchema } from "@k2b/cloud/contracts";
import { replaceUrl } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Chip,
  Empty,
  Failed,
  Illustration,
  Loading,
  Menu,
  type MenuItem,
  Notice,
  Row,
  Section,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createSignal, For, onMount, Show } from "solid-js";
import { z } from "zod";
import { apiClient } from "@/api/client";
import { usePageSwap } from "../lib/page-swap";
import { useAccountsMessages } from "../messages";
import { KEYS_PER_PAGE, type KeyOwner, type KeyPage, toKeyPage } from "./account-keys";
import { useAccountSwitch } from "./account-switch";
import type { AccountKey } from "./api-key-row";
import { confirmRevoke, KeyDialog, keyMark, revokeCredential } from "./credential-dialogs";
import MachineKeyDialog from "./MachineKeyDialog";
import { useApiKeyMessages } from "./messages";
import { shortName } from "./short-name";

/** The account a key section belongs to, as the record's server passes it. */
export type KeyAccount = KeyOwner & {
  name: string;
  /**
   * An account of the organization gets new keys only while active; the keys of a person come from that person, and those
   * of an object from its app: these are only stopped here.
   */
  active: boolean;
  /** The account waits until its app takes it over, so it is not active, but nobody disabled it. */
  waiting?: boolean;
  /**
   * Where the account's keys are managed instead, such as an app's own account (`cloud.app`), whose rotating keys the
   * app's administration owns (`/admin/apps?app=<id>&view=keys`): revoking one there switches the whole app off, so
   * this section shows them read-only with the way there.
   */
  managedAt?: string;
};

export type ApiKeysSectionProps = {
  account: KeyAccount;
  /** The first page the record's server read with `firstKeyPage`; null when it could not be read. */
  first: KeyPage | null;
  /** The person's time zone: dates and a key's last day follow it. */
  timeZone: string;
  /**
   * What the address opens (`?key=`): a key's id opens that key, `new` the dialog for a new key. Without it the
   * section reads `key` from the address itself. The key is found on the first page or as `first.open`, which the
   * server looked up by its id (`firstKeyPage(owner, context, key)`); a key that is gone (revoked, or no key of this
   * account) leaves the list with a short notice.
   */
  open?: string;
};

/** The section keeps what it has open in the address (`?key=`), in place, so a reload shows the same and Back leaves. */
const keepInAddress = (key: string | null) => {
  const url = new URL(location.href);
  if (key) url.searchParams.set("key", key);
  else url.searchParams.delete("key");
  replaceUrl(`${url.pathname}${url.search}${url.hash}`);
};

const AccountPageSchema = z.object({ items: z.array(AdminApiKeySchema), total: z.number() });
const PersonPageSchema = z.object({ credentials: z.array(AdminApiKeySchema), pagination: z.object({ total: z.number() }) });

/**
 * An account's API keys as a section of its record: the true count in the head, one short row per key with its
 * last use, and the pages of the existing API beyond the first, which the server sent. A row opens the key's facts with
 * its account and the owner; "…" and the open key revoke it. Each key of a person has an account of its own, so its menu
 * also disables and enables that account. An active account of the organization gets a new key here; its token shows
 * once, in the dialog. After a change the record is read again.
 */
export default function ApiKeysSection(props: ApiKeysSectionProps) {
  const locale = useLocale();
  const t = useAccountsMessages();
  const words = useApiKeyMessages();
  const toast = useToast();
  const { showChanges } = usePageSwap();
  const switchDeed = useAccountSwitch();
  const [page, setPage] = createSignal(1);
  const [newKeyOpen, setNewKeyOpen] = createSignal(false);
  const [opened, setOpened] = createSignal<AccountKey | null>(null);
  const [gone, setGone] = createSignal(false);
  // a first page the server could not read shows its failure in place; "Erneut versuchen" then asks the API
  const [unread, setUnread] = createSignal(props.first === null);
  const keys = query.create({
    source: () => page(),
    enabled: () => !unread(),
    initial: props.first ? { source: 1, data: props.first } : undefined,
    load: async (number, { abortSignal }) => {
      const owner = props.account;
      const context = { locale: locale(), timeZone: props.timeZone, now: new Date() };
      if (owner.kind !== "person") {
        const response = await coreClient.admin.identity["service-accounts"][":id"]["api-keys"].$get(
          { param: { id: owner.id }, query: { page: String(number), perPage: String(KEYS_PER_PAGE) } },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw new Error(words().keysFailed);
        return toKeyPage(AccountPageSchema.parse(await response.json()), number, context);
      }
      const response = await apiClient["service-accounts"].$get(
        {
          query: { userId: owner.userId, owner: "person", status: "active", page: String(number), per_page: String(KEYS_PER_PAGE) },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(words().keysFailed);
      const answer = PersonPageSchema.parse(await response.json());
      return toKeyPage({ items: answer.credentials, total: answer.pagination.total }, number, context);
    },
  });
  const current = () => (keys.data()?.page === page() ? keys.data() : undefined);
  // the count stays while another page loads
  const total = () => keys.data()?.total ?? props.first?.total;
  const pages = () => Math.max(1, Math.ceil((total() ?? 0) / KEYS_PER_PAGE));
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const creatable = () => props.account.kind === "organization" && props.account.active;
  /** Opens or closes a key, the dialog for a new key, or nothing, and writes it into the address. */
  const show = (target: AccountKey | "new" | null) => {
    setOpened(target === "new" ? null : target);
    setNewKeyOpen(target === "new");
    keepInAddress(target === "new" ? "new" : (target?.id ?? null));
  };
  const create = { label: t().createMachineKey, icon: "plus", onClick: () => show("new") };
  // The address opens on the page's first picture; the dialogs live only in the browser, so the island opens them.
  onMount(() => {
    const wanted = props.open ?? new URLSearchParams(location.search).get("key");
    if (!wanted) return;
    if (wanted === "new") return creatable() ? show("new") : keepInAddress(null);
    // the first page, else the key the server looked up by its id wherever it stands
    const entry = [...(props.first?.keys ?? []), ...(props.first?.open ? [props.first.open] : [])].find(
      (key) => key.id === wanted && key.active,
    );
    if (entry) setOpened(entry);
    else setGone(true);
  });

  const revoke = async (entry: AccountKey) => {
    show(null);
    if (!(await confirmRevoke(t(), words(), entry))) return;
    try {
      await revokeCredential(entry.id, t().revokeApiKeyFailed);
      toast(words().revoked_({ name: shortName(entry.name) }), { status: "ok" });
      await showChanges();
    } catch (failure) {
      // k2b-ui gap: a v2 toast has no description line for the server's reason (baseline in toast-copy).
      toast(failure instanceof Error ? failure.message : t().revokeApiKeyFailed, { status: "bad" });
    }
  };
  const deeds = (entry: AccountKey): MenuItem[] => [
    ...(props.account.kind === "person" ? [switchDeed(entry.account)] : []),
    { label: t().revoke, icon: "key-off", danger: true, onClick: () => void revoke(entry) },
  ];
  /** The quiet sentence under the name: when the key was last used, or since when it works no more. */
  const used = (entry: AccountKey) =>
    !entry.active
      ? words().createdOn({ when: entry.created })
      : entry.expired
        ? words().expiredOn({ when: entry.expires ?? "" })
        : entry.lastUsed
          ? words().usedOn({ when: entry.lastUsed })
          : words().neverUsed;

  return (
    <>
      <Section
        title={words().keysTitle}
        icon="key"
        count={total() === undefined ? undefined : number(total()!)}
        actions={creatable() ? [create] : undefined}
      >
        <Show when={gone()}>
          <Notice
            tone="warn"
            icon="key-off"
            actions={[
              {
                label: words().hideNotice,
                onClick: () => {
                  setGone(false);
                  keepInAddress(null);
                },
              },
            ]}
          >
            {words().keyGone}
          </Notice>
        </Show>
        <Show when={props.account.kind !== "person" && !props.account.active}>
          <Notice tone="warn">
            {props.account.kind === "organization"
              ? words().organizationAccountInactive
              : props.account.active === false && !props.account.waiting
                ? words().accountInactive
                : words().accountWaiting}
          </Notice>
        </Show>
        <Show when={props.account.managedAt}>
          {(href) => (
            <Notice tone="note" icon="apps" actions={[{ label: words().openAppKeys, href: href(), forward: true }]}>
              {words().appKeysManaged}
            </Notice>
          )}
        </Show>
        <Show
          when={!keys.error() && !unread()}
          fallback={
            <Failed
              illustration={<Illustration name="error" />}
              text={words().keysFailed}
              onRetry={() => {
                if (unread()) setUnread(false);
                else void keys.refresh();
              }}
            />
          }
        >
          <Show when={current()} fallback={<Loading rows={5} lines={2} />}>
            {(shown) => (
              <Show
                when={shown().keys.length}
                fallback={
                  <Empty
                    illustration={<Illustration name="welcome" />}
                    text={words().keysEmpty}
                    inlineAction={creatable() ? create : undefined}
                  />
                }
              >
                {/* k2b-ui gap: virtualized list (lane MW); until it lands the section shows one API page of keys at a time. */}
                <For each={shown().keys}>
                  {(entry) => (
                    <Row
                      // k2b-ui gap: Row has no title for its full text; a long name is shortened in the middle, the open key shows it whole.
                      lines={[shortName(entry.name), used(entry)]}
                      mark={keyMark(entry)}
                      onOpen={() => show(entry)}
                      end={
                        <>
                          <Show when={!entry.active || entry.expired}>
                            <Chip status={entry.active ? "warn" : "bad"}>{entry.active ? words().expired : t().revoked}</Chip>
                          </Show>
                          {/* the notice above says it for the one account of any other record */}
                          <Show when={props.account.kind === "person" && entry.active && entry.account.status === "disabled"}>
                            <Chip status="bad">{words().disabled}</Chip>
                          </Show>
                          <Show when={entry.active && !props.account.managedAt}>
                            <Menu label={words().keyActions({ name: shortName(entry.name) })} items={deeds(entry)} />
                          </Show>
                        </>
                      }
                    />
                  )}
                </For>
              </Show>
            )}
          </Show>
        </Show>
      </Section>
      <Show when={pages() > 1}>
        <Bar
          start={<Text type="meta">{words().pageOf({ page: number(page()), pages: number(pages()) })}</Text>}
          end={
            <>
              <Button icon="chevron-left" disabled={page() <= 1 || keys.loading()} onClick={() => setPage((value) => value - 1)}>
                {words().previous}
              </Button>
              <Button forward disabled={page() >= pages() || keys.loading()} onClick={() => setPage((value) => value + 1)}>
                {words().next}
              </Button>
            </>
          }
        />
      </Show>
      <Show when={newKeyOpen() && props.account.kind === "organization" ? props.account : undefined}>
        {(account) => (
          <MachineKeyDialog
            account={{ id: account().id, name: props.account.name }}
            timeZone={props.timeZone}
            close={(changed) => {
              show(null);
              if (changed) void showChanges();
            }}
          />
        )}
      </Show>
      <KeyDialog entry={opened()} close={() => show(null)} revoke={(entry) => void revoke(entry)} managedAt={props.account.managedAt} />
    </>
  );
}
