import { query } from "@k2b/stdlib/solid";
import { Empty, Failed, Illustration, Loading, Section, useLocale } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, Match, on, Show, Switch } from "solid-js";
import { insideMobileApp } from "../../browser/app-session";
import type { CloudResourceRef } from "../../contracts/capabilities";
import { AccountRows } from "./AccountRows";
import { accountList } from "./account-list";
import { accountLine } from "./account-words";
import { type AccountPage, accepted, type Level, refusalText, ServiceAccountError, serviceAccountsOf } from "./api";
import { serviceAccountMessages } from "./messages";
import { objectAccount, objectHome } from "./object-home";
import { RetryNotice } from "./RetryNotice";
import { ServiceAccountDialog } from "./ServiceAccountDialog";

const PAGE_SIZE = 50;

export type ServiceAccountsProps = {
  /** The type of the object with its app, such as `inventory.shelf`. */
  type: string;
  /** The ID of the object. */
  id: string;
  /**
   * Runs after somebody created or deleted an account here, or changed its name or its level, for a page that also shows
   * the access of the accounts somewhere else. It also runs after a request without an answer, because the change may have
   * happened. A new picture or key does not run it.
   */
  onChange?: () => void;
  /**
   * Runs each time the section has read accounts, for a page whose `accessNote` comes from data of its own: read that
   * data here, because somebody else may have changed it too. The section shows the accounts only when the promise has
   * ended, so both change together, and a promise that never ends holds them back. It shows them also when the promise
   * fails; what `accessNote` says then is up to the page.
   */
  onRead?: () => void | Promise<void>;
  /**
   * What a level covers at one account, if that differs in the application: one short phrase in the language of the person.
   * It stands beside the level in the list and below the chosen level in the dialog. `accountId` is null for a new account.
   */
  accessNote?: (access: { accountId: string | null; level: Level }) => string | undefined;
  /**
   * What a program can do with a level here, one sentence in the language of the person. Without it, a card to choose from
   * says the usual sentence, and a level that nobody can choose only "Access".
   */
  levelDescriptions?: Partial<Record<Level, string>>;
  /**
   * Pass a new value after something else on the page changed what the accounts may do, such as the access dialog. The
   * section then reads its accounts again, and an open dialog stays, also one that shows a new key.
   */
  revision?: string | number;
  /** The `id` of the section, for a link that leads to it, such as `service-accounts` for `#service-accounts`; unique on the page. */
  anchor?: string;
};

/**
 * The section "Service accounts" of one object: who works here without being a person, with what level, and with which
 * key. It loads, creates and changes everything through the routes that Cloud adds for a type with `serviceAccounts`; the
 * server decides who may do what. A `Section`, so it stands in a pane, in a dialog or as `extraSections` of the access
 * dialog.
 */
export function ServiceAccounts(props: ServiceAccountsProps) {
  const locale = useLocale();
  const t = () => serviceAccountMessages.resolve([locale()]).t;
  const context = () => ({ t: t(), locale: locale() });
  const sameObject = (left: CloudResourceRef, right: CloudResourceRef) => left.type === right.type && left.id === right.id;
  const object = createMemo((): CloudResourceRef => ({ type: props.type, id: props.id }), undefined, {
    equals: sameObject,
  });

  // client-only: a page shows its object without the accounts. They come from routes that Cloud adds, so no page reads them.
  const list = query.createInfinite<CloudResourceRef, AccountPage & { levels: Level[] }, number>({
    source: object,
    isSameSource: sameObject,
    loadPage: async (ref, { cursor = 1, abortSignal }) => {
      const { routes, param, levels } = await serviceAccountsOf(ref);
      const response = await accepted(
        routes.$get({ param, query: { page: String(cursor), per_page: String(PAGE_SIZE) } }, { init: { signal: abortSignal } }),
      );
      const page = { ...(await response.json()), levels };
      // After the accounts, so that a note about one of them is never older than the account.
      await Promise.allSettled([Promise.resolve().then(() => props.onRead?.())]);
      return page;
    },
    getNextCursor: ({ pagination }) => (pagination.has_next ? pagination.page + 1 : null),
  });
  // An account that moved up a page since an earlier one was read stands once.
  const accounts = createMemo(() => [
    ...new Map(list.pages().flatMap((page) => page.items.map((account) => [account.id, objectAccount(account)] as const))).values(),
  ]);
  type Shown = ReturnType<typeof accounts>[number];
  const levels = () => list.pages()[0]?.levels ?? [];
  const known = () => list.pages().length > 0;
  /** The person lost the right, or never had it: rows from before are not theirs to see any more. */
  const refusal = () => {
    const error = list.error();
    if (!(error instanceof ServiceAccountError)) return null;
    return error.status === 403 || error.code === "SERVICE_ACCOUNTS_NOT_OFFERED" ? refusalText(error, t()) : null;
  };

  /** A dialog belongs to the object it was opened for: it keeps that one, and goes when the section shows another. */
  const [opened, setOpened] = createSignal<{ object: CloudResourceRef; account: Shown | null } | null>(null);
  const open = (account: Shown | null) => setOpened({ object: object(), account });
  createEffect(on(object, () => setOpened(null), { defer: true }));
  const inApp = insideMobileApp();
  const { listed, read, failed } = accountList(list, accounts);
  createEffect(
    on(
      () => props.revision,
      () => void read(),
      { defer: true },
    ),
  );
  const add = () => open(null);
  const empty = () => known() && accounts().length === 0;
  const stale = () => (
    <Show when={failed() === "list"}>
      <RetryNotice title={t().refreshFailed} label={t().retry} onRetry={() => void list.refresh()}>
        {t().refreshFailedText}
      </RetryNotice>
    </Show>
  );

  return (
    <>
      <Section
        id={props.anchor}
        title={t().title}
        summary={refusal() ? undefined : inApp ? `${t().summary} ${t().inApp}` : t().summary}
        actions={known() && !refusal() && !empty() && !inApp ? [{ label: t().add, icon: "plus", onClick: add }] : undefined}
      >
        <Switch>
          <Match when={refusal()}>{(text) => <Empty quiet text={text()} />}</Match>
          <Match when={!known() && list.error()}>
            {(error) => <Failed text={refusalText(error(), t())} retryLabel={t().retry} onRetry={() => void list.refresh()} />}
          </Match>
          <Match when={!known()}>
            <Loading rows={3} lines={2} lead="avatar" />
          </Match>
          <Match when={empty()}>
            {stale()}
            <Empty
              illustration={<Illustration name="welcome" />}
              text={t().empty}
              action={inApp ? undefined : { label: t().add, icon: "plus", onClick: add }}
            />
          </Match>
          <Match when={true}>
            {stale()}
            <AccountRows
              label={t().title}
              accounts={accounts()}
              line={(account) =>
                accountLine(
                  account,
                  context(),
                  account.level ? props.accessNote?.({ accountId: account.id, level: account.level }) : undefined,
                )
              }
              time={context()}
              paging={
                failed() === "list"
                  ? undefined
                  : { hasMore: list.hasMore, loadingMore: list.loadingMore, loadMore: list.loadMore, error: list.error }
              }
              onOpen={open}
            />
          </Match>
        </Switch>
      </Section>
      <Show when={opened()} keyed>
        {(shown) => {
          const home = objectHome({
            object: shown.object,
            levels: levels(),
            onChange: () => props.onChange?.(),
            accessNote: (access) => props.accessNote?.(access),
            get t() {
              return t();
            },
            get locale() {
              return locale();
            },
            get levelDescriptions() {
              return props.levelDescriptions;
            },
          });
          return (
            <ServiceAccountDialog
              home={home}
              account={shown.account}
              list={{ listed, read }}
              // An answer that comes late never closes the dialog that somebody opened since.
              close={() => setOpened((now) => (now === shown ? null : now))}
            />
          );
        }}
      </Show>
    </>
  );
}
