import { query } from "@k2b/stdlib/solid";
import { Empty, Notice, Section, useLocale, useToast } from "@k2b/ui/v2";
import type { InferResponseType } from "hono/client";
import { createEffect, createMemo, createSignal, type JSX, onMount, Show, untrack } from "solid-js";
import { z } from "zod";
import { cloudAvatarImage } from "../../account/avatar-url";
import { coreClient } from "../../clients/core";
import { AvatarStateSchema } from "../../contracts/profile";
import { AccountRows } from "./AccountRows";
import type { AccountDraft } from "./account-home";
import { keyLine } from "./account-words";
import { accepted } from "./api";
import { KEY_VALIDITIES } from "./key-time";
import { PersonMotif } from "./PersonMotif.port";
import { type AccountPerson, personHome } from "./person-home";
import { personAccountWords } from "./person-messages";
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
  wanted: z.object({ validity: z.enum([...KEY_VALIDITIES, "keep"]).nullable(), endless: z.boolean() }),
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
  /** Leaves the page to sign in again and keeps the first of `drafts` that the browser has room for. False when it has none for any. */
  signInAgain: (drafts: readonly unknown[]) => boolean;
  /** What was kept, once, after the person came back, and whether they signed in. Null when they did not come from there. */
  takeDraft: () => { draft: unknown; signedIn: boolean } | null;
}) => {
  const locale = useLocale();
  const toast = useToast();
  const t = createMemo(() => personAccountWords(locale()));
  // The words "today" and "ends in 3 days" follow the clock of the server, so the first picture is the one it sent.
  const [now, setNow] = createSignal(new Date(props.now));
  const ahead = Date.parse(props.now) - Date.now();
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
  const refresh = async (id: string | undefined) => {
    // Not `refresh`: that joins a request on its way, which may have left before the change.
    const read = await list.invalidate().then(
      () => true,
      () => false,
    );
    // The list shows a failure and keeps its rows from before. They are no answer to what the account is now.
    return read ? accounts().find((account) => account.id === id) : undefined;
  };

  const [opened, setOpened] = createSignal<{ account: Account | null; draft?: AccountDraft } | null>(null);
  const create = () => setOpened({ account: null });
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
    makesKeys: props.mayCreate,
    signInAgain: ({ picture, ...draft }) => {
      const kept = { ...draft, personId: props.person.id };
      // A photo can be too large for the browser. Then the rest stays.
      return props.signInAgain([{ ...kept, picture }, kept]);
    },
  });

  /** A draft whose account stands on a page of the list that is not here yet. */
  const [waiting, setWaiting] = createSignal<AccountDraft | null>(null);
  onMount(() => {
    const returned = props.takeDraft();
    if (!returned) return;
    const draft = DraftSchema.safeParse(returned.draft).data;
    // A link in an email signs in in another tab, where nothing was kept.
    if (!draft) return void (returned.signedIn && toast(t().draftLost, { status: "bad" }));
    if (draft.personId !== props.person.id) return;
    if (draft.accountId) setWaiting(draft);
    else setOpened({ account: null, draft });
  });
  // Every read of the list that ends comes by here again: `loadMore` alone does not say whether it loaded anything.
  createEffect(() => {
    const draft = waiting();
    if (!draft) return;
    const account = accounts().find(({ id }) => id === draft.accountId);
    // The person went on with something else. Their dialog stays, and none comes up after it.
    if (opened()) toast(t().draftDropped);
    else if (account) setOpened({ account, draft });
    // The notice above the list says that the draft waits, and "Try again" goes on.
    else if (list.loadingMore() || list.refreshing() || list.error()) return;
    else if (list.hasMore()) return void untrack(list.loadMore);
    else toast(t().draftGone, { status: "bad" });
    setWaiting(null);
  });

  /** One group. The list goes on in the last one, because the server sends the groups one after the other. */
  const group = (title: string, shown: () => Account[], last: () => boolean): JSX.Element => (
    <Show when={shown().length > 0}>
      <Section title={title}>
        <AccountRows
          label={title}
          accounts={shown()}
          line={(account) => keyLine(account, time())}
          time={time()}
          paging={last() ? { hasMore: list.hasMore, loadingMore: list.loadingMore, loadMore: list.loadMore, error: list.error } : undefined}
          onOpen={(account) => setOpened({ account })}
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
        <Show when={list.error() && !list.loadingMore()}>
          <Notice tone="warn" title={t().refreshFailed} actions={[{ label: t().retry, onClick: () => void list.refresh() }]}>
            {waiting() ? t().draftWaits : t().refreshFailedText}
          </Notice>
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
            refresh={refresh}
            // An answer that comes late never closes the dialog that somebody opened since.
            close={() => setOpened((current) => (current === shown ? null : current))}
          />
        )}
      </Show>
    ),
  };
};
