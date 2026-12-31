import { query } from "@k2b/stdlib/solid";
import { Chip, Empty, Failed, Icon, Illustration, Loading, Notice, Row, Section, useLocale, VirtualList } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, Match, on, Show, Switch } from "solid-js";
import { insideMobileApp } from "../../browser/app-session";
import type { CloudResourceRef } from "../../contracts/capabilities";
import { accountImage, accountLine, accountMark } from "./account-words";
import { type Account, type AccountPage, accepted, type Level, refusalText, ServiceAccountError, serviceAccountsOf } from "./api";
import { serviceAccountMessages } from "./messages";
import { ServiceAccountDialog } from "./ServiceAccountDialog";

const PAGE_SIZE = 50;

export type ServiceAccountsProps = {
  /** The type of the object with its app, such as `inventory.shelf`. */
  type: string;
  /** The ID of the object. */
  id: string;
  /** What a program can do with a level here, one sentence in the language of the person. Other levels keep their own. */
  levelDescriptions?: Partial<Record<Level, string>>;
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
      return { ...(await response.json()), levels };
    },
    getNextCursor: ({ pagination }) => (pagination.has_next ? pagination.page + 1 : null),
  });
  // An account that moved up a page since an earlier one was read stands once.
  const accounts = createMemo<Account[]>(() => [
    ...new Map(list.pages().flatMap((page) => page.items.map((account) => [account.id, account] as const))).values(),
  ]);
  const levels = () => list.pages()[0]?.levels ?? [];
  const known = () => list.pages().length > 0;
  /** The person lost the right, or never had it: rows from before are not theirs to see any more. */
  const refusal = () => {
    const error = list.error();
    if (!(error instanceof ServiceAccountError)) return null;
    return error.status === 403 || error.code === "SERVICE_ACCOUNTS_NOT_OFFERED" ? refusalText(error, t()) : null;
  };

  /** A dialog belongs to the object it was opened for: it keeps that one, and goes when the section shows another. */
  const [opened, setOpened] = createSignal<{ object: CloudResourceRef; account: Account | null } | null>(null);
  const open = (account: Account | null) => setOpened({ object: object(), account });
  createEffect(on(object, () => setOpened(null), { defer: true }));
  const inApp = insideMobileApp();
  const refresh = async (id: string | undefined) => {
    await list.refresh();
    return accounts().find((account) => account.id === id);
  };
  const add = () => open(null);
  const empty = () => known() && accounts().length === 0;

  return (
    <>
      <Section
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
            <Empty
              illustration={<Illustration name="welcome" />}
              text={t().empty}
              action={inApp ? undefined : { label: t().add, icon: "plus", onClick: add }}
            />
          </Match>
          <Match when={true}>
            <Show when={list.error() && !list.loadingMore()}>
              <Notice tone="warn" title={t().refreshFailed} actions={[{ label: t().retry, onClick: () => void list.refresh() }]}>
                {t().refreshFailedText}
              </Notice>
            </Show>
            <VirtualList
              label={t().title}
              items={accounts()}
              rowKey={(account) => account.id}
              lines={2}
              loadingShape={{ lead: "avatar" }}
              paging={{ hasMore: list.hasMore, loadingMore: list.loadingMore, loadMore: list.loadMore, error: list.error }}
              row={(account) => (
                <Row
                  avatar={{ name: account().name, image: accountImage(account()) }}
                  lines={[account().name, accountLine(account(), context())]}
                  end={
                    <>
                      <Show when={accountMark(account(), context())}>{(mark) => <Chip status={mark().status}>{mark().label}</Chip>}</Show>
                      <Icon name="chevron-right" tone="subtle" />
                    </>
                  }
                  onOpen={() => open(account())}
                />
              )}
            />
          </Match>
        </Switch>
      </Section>
      <Show when={opened()} keyed>
        {(shown) => (
          <ServiceAccountDialog
            object={shown.object}
            levels={levels()}
            levelDescriptions={props.levelDescriptions}
            account={shown.account}
            t={t()}
            locale={locale()}
            refresh={refresh}
            // An answer that comes late never closes the dialog that somebody opened since.
            close={() => setOpened((now) => (now === shown ? null : now))}
          />
        )}
      </Show>
    </>
  );
}
