import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { mutation, query } from "@k2b/stdlib/solid";
import {
  Bar,
  Button,
  Dialog,
  Empty,
  Failed,
  Illustration,
  Inline,
  List,
  Loading,
  Menu,
  Nav,
  type NavGroup,
  Notice,
  Pane,
  Prose,
  Row,
  Tabs,
  Text,
  useLocale,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import GridsV2Frame, { TRASH } from "../_frame/GridsV2Frame";
import type { BaseLink, BaseView } from "../bases/api";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import type { BaseCode } from "../model";
import { GRIDS_BASE, v2Paths } from "../paths";
import { dateText } from "../record-values";
import { changeTrash, readBaseTrash, readRecordTrash, TrashError } from "./api";
import { trashMessages } from "./messages";
import type { TrashEntry, TrashTable, TrashView } from "./model";

type TrashIntent = { entry: TrashEntry; operation: "restore" | "purge"; focusOrigin?: Element | null };

export type TrashScreenProps = {
  base?: BaseView;
  bases: BaseLink[];
  draftsBase?: string;
  draftsTable?: string;
  table?: TrashTable;
  page: TrashView | null;
  after?: string;
  timeZone: string;
  /** The base's Code for the sidebar (`startBaseCode`); absent when the person does not see it. */
  code?: BaseCode;
};

/** SSR supplies one page; the address owns table/cursor and every mutation keeps its revision/deletion fence. */
export default function TrashScreen(props: TrashScreenProps) {
  const locale = useLocale();
  const t = () => trashMessages.resolve([locale()]).t;
  const purgeLabel = () => (props.base ? t().removeDraft : t().purge);
  const [enabled, setEnabled] = createSignal(props.page !== null);
  const toast = useToast();
  const source = () => `${props.base?.id ?? "bases"}/${props.table?.name ?? ""}/${props.after ?? ""}`;
  const items = query.create({
    source,
    initial: { source: source(), data: props.page },
    enabled,
    load: (_source, { abortSignal }): Promise<TrashView> =>
      props.base && !props.table
        ? Promise.resolve({ entries: [], next: null })
        : props.base && props.table
          ? readRecordTrash(props.base.id, props.table, props.base.permission, props.after, abortSignal)
          : readBaseTrash(props.after, abortSignal),
  });
  const readFailed = createMemo<boolean>((failed) => !!items.error() || (items.refreshing() && failed), false);
  const retryRead = () => {
    setEnabled(true);
    void items.refresh();
  };
  const listScope = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-k2-part=List]")).find(
      (list) => list.getAttribute("aria-label") === (props.base ? t().records : t().bases),
    );
  const actionControl = (entry: TrashEntry, operation: "restore" | "purge") => {
    const index = items.data()?.entries.findIndex((item) => item.id === entry.id) ?? -1;
    const row = listScope()?.querySelectorAll(".k2-row").item(index);
    return Array.from(row?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
      (button) =>
        button.getAttribute("aria-label") ===
        `${operation === "restore" ? t().restore : entry.purgeStarted ? t().continueRemoval : t().more}: ${entry.name}`,
    );
  };
  // List anchors scrolling, but does not restore focus when a mutation removes its row.
  const refreshAfterRemoval = async (entry: TrashEntry, operation: "restore" | "purge", focusOrigin?: Element | null) => {
    const active = document.activeElement;
    const ownsFocus =
      active === document.body || active === focusOrigin || !!actionControl(entry, operation)?.closest(".k2-row")?.contains(active);
    const before = items.data()?.entries ?? [];
    const index = before.findIndex((item) => item.id === entry.id);
    const neighbours = [...before.slice(index + 1), ...before.slice(0, index).reverse()];
    await items.refresh();
    if (!ownsFocus || items.data()?.entries.some((item) => item.id === entry.id)) return;
    // Keep a deliberate focus move made while the confirming read was in flight.
    if (document.activeElement !== active && document.activeElement !== document.body) return;
    const remaining = items.data()?.entries ?? [];
    for (const neighbour of neighbours) {
      const current = remaining.find((item) => item.id === neighbour.id);
      if (!current) continue;
      const control = actionControl(current, operation);
      if (control && !control.disabled) {
        control.focus();
        return;
      }
    }
    const list = listScope();
    if (list) {
      list.tabIndex = -1;
      list.focus();
    }
  };
  const actions = mutation.keyed((_id: string) => ({
    onBefore: async (intent: TrashIntent, { cancel }) => {
      const { entry, operation } = intent;
      if (
        operation === "purge" &&
        !(await Dialog.confirm({
          title: props.base ? t().removeDraftQuestion : t().purgeQuestion({ name: entry.name }),
          description: props.base ? t().purgeRecord({ name: entry.name }) : t().purgeBase,
          confirm: purgeLabel(),
          cancel: t().cancel,
          danger: true,
        }))
      )
        return cancel();
      // A closing dialog can return focus to a neighbouring enabled control.
      return { ...intent, focusOrigin: document.activeElement };
    },
    mutation: ({ entry, operation }: TrashIntent, { abortSignal }: { abortSignal: AbortSignal }) =>
      changeTrash(props.base?.id, props.table?.name, entry, operation, abortSignal),
    onSuccess: (_done, context) => {
      if (!context) return;
      toast(
        context.operation === "restore"
          ? t().restored({ name: context.entry.name })
          : props.base
            ? t().removedDraft({ name: context.entry.name })
            : t().purged({ name: context.entry.name }),
        {
          status: "ok",
          action: context.operation === "restore" ? { label: t().open, href: entryHref(context.entry) } : undefined,
        },
      );
      void refreshAfterRemoval(context.entry, context.operation, context.focusOrigin);
    },
    onError: (error, _context, run) => {
      const ruleRefusal = error instanceof TrashError && error.status === 400;
      const retryable =
        error instanceof TrashError
          ? error.busy || error.code === "PURGE_PENDING" || error.code === "PURGE_GUARD_UNAVAILABLE" || error.status === 503
          : error instanceof TypeError;
      toast(errorText(error), {
        status: "bad",
        retry: retryable ? run.retry : undefined,
        action:
          ruleRefusal && props.base && props.table
            ? { label: t().adjustRules, href: v2Paths.config(props.base.id, props.table.name, "regeln") }
            : ruleRefusal || retryable
              ? undefined
              : { label: t().refresh, onClick: retryRead },
      });
      void items.refresh();
    },
  }));
  const errorText = (error: unknown) => {
    if (!(error instanceof TrashError)) return t().writeFailed;
    if (error.busy) return t().busy;
    if (error.code === "PURGE_PENDING") return t().pending;
    if (error.code === "PURGE_GUARD_UNAVAILABLE") return t().guard;
    if (error.code === "PURGE_HELD") return props.base ? t().held : t().baseHeld;
    if (error.code === "RETENTION_POLICY_REQUIRED") return props.base ? t().policyRequired : t().basePolicy;
    if (error.code === "RETENTION_PENDING") return props.base ? t().retained : t().baseRetained;
    if (error.code === "BASE_PURGING" || error.code === "RECORD_PURGING") return t().purging;
    if (error.status === 400) {
      const message = error.message.trim();
      // Without a configured rule message the API can carry the engine diagnostic.
      const diagnostic = message === error.code || /\bgrids:[a-z_]+|\b(?:UNIQUE|CHECK|NOT NULL|FOREIGN KEY) constraint\b/.test(message);
      return message && !diagnostic ? error.message : t().ruleRefused;
    }
    if (error.status === 403) return t().forbidden;
    if (error.status === 409 && (error.code === "RECORD_CHANGED" || error.code === "CONFLICT")) return t().changed;
    return error.status === 404 ? t().changed : t().writeFailed;
  };
  const draftsBase = () => props.base?.id ?? (props.bases.length ? (props.draftsBase ?? props.bases[0]?.id) : undefined);
  const draftsTable = () => props.table?.name ?? props.draftsTable;
  const draftsPath = () => {
    const base = draftsBase();
    return base ? v2Paths.trash(base, draftsTable()) : GRIDS_BASE;
  };
  const tableItems = () => {
    const base = props.base;
    return base
      ? base.tables.map((table) => ({
          label: table.label,
          href: v2Paths.trash(base.id, table.name),
          page: table.name === props.table?.name,
        }))
      : [];
  };
  const path = (after?: string) =>
    props.base ? v2Paths.trash(props.base.id, props.table?.name, after) : v2Paths.trashBases(after, draftsBase(), draftsTable());
  const entryHref = (entry: TrashEntry) =>
    props.base && props.table ? v2Paths.record(props.base.id, props.table.name, entry.id) : v2Paths.base(entry.id);
  const body = () => (
    <Pane
      label={t().trash}
      print
      head={
        <Bar
          start={
            <Tabs
              label={t().trash}
              items={[
                ...(draftsBase()
                  ? [
                      { label: t().drafts, href: draftsPath(), current: !!props.base },
                      { label: t().expired, href: v2Paths.expired(draftsBase() ?? "") },
                    ]
                  : []),
                { label: t().bases, href: v2Paths.trashBases(undefined, draftsBase(), draftsTable()), current: !props.base },
              ]}
            />
          }
        />
      }
      status={
        props.base ? (
          <Bar
            start={
              <Inline>
                <Menu label={t().table} disabled={!props.base.tables.length} items={tableItems()}>
                  {props.base.tables.find((table) => table.name === props.table?.name)?.label ?? t().table}
                </Menu>
                <Show when={items.data()?.total !== undefined}>
                  <Text type="meta">
                    {t().draftCount({
                      count: (items.data()?.total ?? 0).toLocaleString(locale()),
                      more: items.data()?.totalCapped ?? false,
                    })}
                  </Text>
                </Show>
              </Inline>
            }
          />
        ) : undefined
      }
    >
      <Prose>
        <Text type="meta">{props.base ? t().draftHint : t().basesHint}</Text>
      </Prose>
      <Show when={items.data() && readFailed()}>
        <Notice tone="bad" title={t().failed} actions={[{ label: t().retry, onClick: retryRead }]}>
          {""}
        </Notice>
      </Show>
      <Show
        when={props.base && !props.table}
        fallback={
          <Show
            when={items.data()}
            fallback={
              items.loading() || items.refreshing() ? (
                <Loading rows={3} lines={2} lead="mark" />
              ) : (
                <Failed illustration={<Illustration name="error" />} text={t().failed} onRetry={retryRead} />
              )
            }
          >
            {(page) => (
              <>
                <List label={props.base ? t().records : t().bases}>
                  <For each={page().entries}>
                    {(entry) => {
                      const restore = actions(`restore:${entry.id}`);
                      const remove = actions(`purge:${entry.id}`);
                      const removing = () => remove.status() === "pending" || remove.loading();
                      const restoring = () => restore.status() === "pending" || restore.loading();
                      const by = () =>
                        entry.person?.name && entry.person.name !== entry.deletedBy
                          ? entry.person.name
                          : entry.deletedBy.startsWith("service_account:")
                            ? t().machine
                            : t().unknown;
                      return (
                        <Row
                          strong
                          mark={{ icon: entry.icon, color: entry.color }}
                          lines={[entry.name, t().deleted({ at: dateText(entry.deletedAt, locale(), true, props.timeZone), by: by() })]}
                          states={entry.purgeStarted ? <Text type="meta">{t().pending}</Text> : undefined}
                          end={
                            <>
                              <Show when={entry.restore}>
                                <Button
                                  icon="restore"
                                  label={`${t().restore}: ${entry.name}`}
                                  variant="text"
                                  mutation={restore}
                                  disabled={removing()}
                                  action={() => restore.mutate({ entry, operation: "restore" })}
                                  failed={false}
                                />
                              </Show>
                              <Show when={entry.purge}>
                                <Show
                                  when={entry.purgeStarted}
                                  fallback={
                                    <Menu
                                      label={`${t().more}: ${entry.name}`}
                                      disabled={removing() || restoring()}
                                      items={[
                                        {
                                          label: purgeLabel(),
                                          icon: "trash",
                                          danger: true,
                                          disabled: removing() || restoring(),
                                          onClick: () => void remove.mutate({ entry, operation: "purge" }),
                                        },
                                      ]}
                                    />
                                  }
                                >
                                  <Button
                                    danger
                                    icon="refresh"
                                    label={`${t().continueRemoval}: ${entry.name}`}
                                    variant="text"
                                    mutation={remove}
                                    disabled={restoring()}
                                    failed={false}
                                    action={() => remove.mutate({ entry, operation: "purge" })}
                                  />
                                </Show>
                              </Show>
                            </>
                          }
                        />
                      );
                    }}
                  </For>
                </List>
                <Show when={!page().entries.length}>
                  <Empty
                    illustration={<Illustration name="done" />}
                    text={props.after ? t().emptyPage : props.table ? t().emptyTable : t().emptyBases}
                  />
                </Show>
                <Show when={props.after || page().next}>
                  <Bar
                    start={
                      props.after ? (
                        <Button variant="text" href={path()}>
                          {t().first}
                        </Button>
                      ) : undefined
                    }
                    end={
                      page().next ? (
                        <Button variant="text" href={path(page().next ?? undefined)}>
                          {t().next}
                        </Button>
                      ) : undefined
                    }
                  />
                </Show>
              </>
            )}
          </Show>
        }
      >
        <Empty illustration={<Illustration name="welcome" />} text={t().noTables} />
      </Show>
    </Pane>
  );
  const groups = (): NavGroup[] => [
    {
      items: [
        { label: t().overview, icon: "arrow-left", href: GRIDS_BASE },
        { label: t().bases, icon: "trash", current: true, href: v2Paths.trashBases() },
      ],
    },
  ];
  return props.base ? (
    <GridsV2Frame base={frameBase(props.base, basesMessages.resolve([locale()]).t.tables, props.code)} bases={props.bases} current={TRASH}>
      {body()}
    </GridsV2Frame>
  ) : (
    <>
      <V2WorkspaceNavigation label="Grids" groups={groups()} />
      <Workspace sidebar={<Nav title="Grids" icon="table" groups={groups()} />}>{body()}</Workspace>
    </>
  );
}
