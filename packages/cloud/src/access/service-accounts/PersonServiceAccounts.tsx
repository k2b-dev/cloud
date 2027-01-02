import { query } from "@k2b/stdlib/solid";
import { Empty, Section, useLocale, useToast } from "@k2b/ui/v2";
import type { InferResponseType } from "hono/client";
import { createMemo, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import { z } from "zod";
import { cloudAvatarImage } from "../../account/avatar-url";
import { coreClient } from "../../clients/core";
import { AvatarStateSchema } from "../../contracts/profile";
import { AccountRows } from "./AccountRows";
import { type AccountDraft, type HomeAccount, readAccount } from "./account-home";
import { accountList } from "./account-list";
import { keyLine } from "./account-words";
import { accepted } from "./api";
import { KEY_VALIDITIES } from "./key-time";
import { PersonAccessField } from "./PersonAccessField";
import { PersonMotif } from "./PersonMotif.port";
import { type AccountPerson, personHome } from "./person-home";
import { personAccountWords } from "./person-messages";
import { RetryNotice } from "./RetryNotice";
import { ServiceAccountDialog } from "./ServiceAccountDialog";

type AccountPage = InferResponseType<(typeof coreClient.me)["service-accounts"]["$get"], 200>;
type Account = AccountPage["items"][number];

/** How many accounts the server renders and each later request brings. */
export const PERSON_SERVICE_ACCOUNTS_PAGE_SIZE = 50;

/** What waited in this tab while the person signed in again. Another person may have signed in, so it names its own. */
const DraftSchema = z.object({
  personId: z.string(),
  accountId: z.string().nullable(),
  name: z.string().nullable(),
  access: z.string().nullable(),
  withKey: z.boolean(),
  wanted: z.object({
    validity: z.enum([...KEY_VALIDITIES, "keep"]).nullable(),
    endless: z.boolean(),
    day: z.union([z.iso.date(), z.literal("")]).optional(),
  }),
  picture: AvatarStateSchema.optional(),
});

/**
 * The page "Service accounts" in a person's own account: the accounts they created, in two groups by what the accounts
 * may do, and the dialog that `<ServiceAccounts>` of an object opens too. The server renders the first page of the list.
 */
export const usePersonServiceAccounts = (props: {
  person: AccountPerson;
  initial: AccountPage;
  /** The time of the server's answer. The device of the person may show another one. */
  now: string;
  timeZone: string;
  /** False for the emergency account, which gets neither accounts nor keys. */
  mayCreate: boolean;
  /** Leaves the page to sign in again and keeps `draft`. False when the browser has no room for it. */
  signInAgain: (draft: unknown) => boolean;
  /**
   * What was kept after the person came back, and whether they signed in. Null when they did not come from there. A reload
   * finds it again until `forget`.
   */
  returned: () => { draft: unknown; signedIn: boolean; forget: () => void } | null;
}) => {
  const locale = useLocale();
  const toast = useToast();
  const t = createMemo(() => personAccountWords(locale()));
  // The words "today" and "ends in 3 days" follow the clock of the server, so the first picture is the one it sent.
  const [now, setNow] = createSignal(new Date(props.now));
  // The time of the answer is behind by the time that the page took to load, so the clock of the device counts unless it
  // is a minute or more off.
  const off = Date.parse(props.now) - Date.now();
  const ahead = Math.abs(off) < 60_000 ? 0 : off;
  const clock = () => new Date(Date.now() + ahead);
  const time = () => ({ t: t(), locale: locale(), now: now(), timeZone: props.timeZone });

  const list = query.createInfinite<string, AccountPage, number>({
    source: () => props.person.id,
    initial: { source: props.person.id, pages: [props.initial] },
    loadPage: async (_, { cursor = 1, abortSignal }) => {
      const response = await accepted(
        coreClient.me["service-accounts"].$get(
          { query: { page: String(cursor), per_page: String(PERSON_SERVICE_ACCOUNTS_PAGE_SIZE) } },
          { init: { signal: abortSignal } },
        ),
      );
      const page = await response.json();
      setNow(clock());
      return page;
    },
    getNextCursor: ({ pagination }) => (pagination.has_next ? pagination.page + 1 : null),
  });
  // An account that moved to another page since an earlier one was read stands once.
  const accounts = createMemo<Account[]>(() => [
    ...new Map(list.pages().flatMap((page) => page.items.map((account) => [account.id, account] as const))).values(),
  ]);
  const own = createMemo(() => accounts().filter(({ access }) => access === "own"));
  const owner = createMemo(() => accounts().filter(({ access }) => access === "owner"));
  const empty = () => accounts().length === 0;
  const { listed, read, failed } = accountList(list, accounts);

  const [opened, setOpened] = createSignal<{ account: HomeAccount | null; draft?: AccountDraft } | null>(null);
  const home = personHome({
    person: props.person,
    get t() {
      return t();
    },
    get locale() {
      return locale();
    },
    timeZone: props.timeZone,
    now: clock,
    AccessField: (field) => <PersonAccessField {...field} t={t()} />,
    makesKeys: props.mayCreate,
    signInAgain: (draft) => props.signInAgain({ ...draft, personId: props.person.id }),
  });

  /** A draft that waits for its account, which can stand on a page of the list that is not here, and whether asking failed. */
  const [waiting, setWaiting] = createSignal<{ draft: AccountDraft; accountId: string; forget: () => void } | null>(null);
  const [askFailed, setAskFailed] = createSignal(false);
  onCleanup(() => setWaiting(null));
  const goOn = async () => {
    const kept = waiting();
    if (!kept) return;
    const account = listed(kept.accountId) ?? (await readAccount(home, kept.accountId).catch(() => undefined));
    // The person went on with something else.
    if (waiting() !== kept) return;
    // The notice above the list says that the draft waits, and "Try again" goes on.
    if (account === undefined) return void setAskFailed(true);
    if (account) setOpened({ account, draft: kept.draft });
    else toast(t().draftGone, { status: "bad" });
    kept.forget();
    setWaiting(null);
  };
  /** The person goes on with something else: a draft that waits comes up neither now nor after a reload. */
  const open = (account: Account | null) => {
    const kept = waiting();
    if (kept) {
      kept.forget();
      setWaiting(null);
      toast(t().draftDropped);
    }
    setOpened({ account });
  };
  const create = () => open(null);
  onMount(() => {
    const returned = props.returned();
    if (!returned) return;
    const draft = DraftSchema.safeParse(returned.draft).data;
    const { forget } = returned;
    if (draft?.accountId && draft.personId === props.person.id) {
      setWaiting({ draft, accountId: draft.accountId, forget });
      return void goOn();
    }
    forget();
    // A link in an email signs in in another tab, where nothing was kept.
    if (!draft) return void (returned.signedIn && toast(t().draftLost, { status: "bad" }));
    if (draft.personId === props.person.id) setOpened({ account: null, draft });
  });
  /** One message for one failure: the one above the list, which also says what waits, or the one at its end for the next page. */
  const draftWaits = () => waiting() !== null && askFailed();
  const says = () => failed() === "list" || draftWaits();
  const tryAgain = () => {
    if (failed()) void list.refresh();
    void goOn();
  };
  /** One group. The list goes on in the last one, because the server sends the groups one after the other. */
  const group = (title: string, shown: () => Account[], last: () => boolean): JSX.Element => (
    <Show when={shown().length > 0}>
      <Section title={title}>
        <AccountRows
          label={title}
          accounts={shown()}
          line={(account) => keyLine(account, time())}
          time={time()}
          paging={
            last() && !says()
              ? { hasMore: list.hasMore, loadingMore: list.loadingMore, loadMore: list.loadMore, error: list.error }
              : undefined
          }
          onOpen={open}
        />
      </Section>
    </Show>
  );

  return {
    /** Opens the dialog for a new account. Undefined where the page itself offers it, or where nobody may. */
    create: () => (props.mayCreate && !empty() ? create : undefined),
    label: () => t().add,
    section: (): JSX.Element => (
      <>
        <Show when={says()}>
          <RetryNotice title={t().refreshFailed} label={t().retry} onRetry={tryAgain}>
            {draftWaits() ? t().draftWaits : t().refreshFailedText}
          </RetryNotice>
        </Show>
        <Show
          when={!empty()}
          fallback={
            <Empty
              fill
              illustration={
                <PersonMotif
                  name={props.person.name}
                  image={cloudAvatarImage({
                    kind: "user",
                    userId: props.person.id,
                    avatarHash: props.person.avatarHash ?? undefined,
                  })}
                />
              }
              text={props.mayCreate ? t().emptyText : t().emergency}
              inlineAction={props.mayCreate ? { label: t().add, onClick: create } : undefined}
            />
          }
        >
          {group(t().ownGroup, own, () => owner().length === 0)}
          {group(t().ownerGroup, owner, () => true)}
        </Show>
      </>
    ),
    dialog: (): JSX.Element => (
      <Show when={opened()} keyed>
        {(shown) => (
          <ServiceAccountDialog
            home={home}
            account={shown.account}
            draft={shown.draft}
            list={{ listed, read }}
            // An answer that comes late never closes the dialog that somebody opened since.
            close={() => setOpened((current) => (current === shown ? null : current))}
          />
        )}
      </Show>
    ),
  };
};
