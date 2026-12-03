import { mutation, query } from "@k2b/stdlib/solid";
import {
  Bar,
  Button,
  Dialog,
  Empty,
  Failed,
  List,
  Loading,
  Menu,
  Nav,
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
import { GRIDS_V2_BASE, v2Paths } from "../paths";
import { dateText } from "../record-values";
import { changeTrash, readBaseTrash, readRecordTrash, TrashError } from "./api";
import { trashMessages } from "./messages";
import type { TrashEntry, TrashTable, TrashView } from "./model";

export type TrashScreenProps = {
  base?: BaseView;
  bases: BaseLink[];
  draftsBase?: string;
  draftsTable?: string;
  table?: TrashTable;
  page: TrashView | null;
  after?: string;
  timeZone: string;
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
    load: (_source, { abortSignal }) =>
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
  const actions = mutation.keyed((_id: string) => ({
    onBefore: async (intent: { entry: TrashEntry; operation: "restore" | "purge" }, { cancel }) => {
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
      return intent;
    },
    mutation: (
      { entry, operation }: { entry: TrashEntry; operation: "restore" | "purge" },
      { abortSignal }: { abortSignal: AbortSignal },
    ) => changeTrash(props.base?.id, props.table?.name, entry, operation, abortSignal),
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
      void items.refresh();
    },
    onError: (error, _context, run) => {
      const ruleRefusal = error instanceof TrashError && error.status === 400;
      const retryable =
        error instanceof TrashError
          ? error.code === "PURGE_PENDING" || error.code === "PURGE_GUARD_UNAVAILABLE" || error.status === 503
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
    if (error.code === "PURGE_PENDING") return t().pending;
    if (error.code === "PURGE_GUARD_UNAVAILABLE") return t().guard;
    if (error.status === 400) {
      const message = error.message.trim();
      // Without a configured rule message the API can carry the engine diagnostic.
      const diagnostic = message === error.code || /\bgrids:[a-z_]+|\b(?:UNIQUE|CHECK|NOT NULL|FOREIGN KEY) constraint\b/.test(message);
      return message && !diagnostic ? error.message : t().ruleRefused;
    }
    if (error.status === 403) return t().forbidden;
    if (error.status === 409 && error.code === "RECORD_CHANGED") return t().changed;
    return error.status === 404 ? t().changed : error.message || t().writeFailed;
  };
  const draftsBase = () => props.base?.id ?? (props.bases.length ? (props.draftsBase ?? props.bases[0]?.id) : undefined);
  const draftsTable = () => props.table?.name ?? props.draftsTable;
  const draftsPath = () => {
    const base = draftsBase();
    return base ? v2Paths.trash(base, draftsTable()) : GRIDS_V2_BASE;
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
                ...(draftsBase() ? [{ label: t().drafts, href: draftsPath(), current: !!props.base }] : []),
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
              <Menu label={t().table} disabled={!props.base.tables.length} items={tableItems()}>
                {props.base.tables.find((table) => table.name === props.table?.name)?.label ?? t().table}
              </Menu>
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
                <Failed text={t().failed} onRetry={retryRead} />
              )
            }
          >
            {(page) => (
              <>
                <Show when={page().entries.length} fallback={<Empty icon="trash" text={t().empty} />}>
                  <List label={props.base ? t().records : t().bases}>
                    <For each={page().entries}>
                      {(entry) => {
                        const action = actions(entry.id);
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
                                    mutation={action}
                                    action={() => action.mutate({ entry, operation: "restore" })}
                                    failed={false}
                                  />
                                </Show>
                                <Show when={entry.purge}>
                                  <Menu
                                    label={`${t().more}: ${entry.name}`}
                                    disabled={action.loading()}
                                    items={[
                                      {
                                        label: purgeLabel(),
                                        icon: "trash",
                                        danger: true,
                                        disabled: action.loading(),
                                        onClick: () => void action.mutate({ entry, operation: "purge" }),
                                      },
                                    ]}
                                  />
                                </Show>
                              </>
                            }
                          />
                        );
                      }}
                    </For>
                  </List>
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
        <Empty icon="table" text={t().noTables} />
      </Show>
    </Pane>
  );
  return props.base ? (
    <GridsV2Frame base={frameBase(props.base, basesMessages.resolve([locale()]).t.tables)} bases={props.bases} current={TRASH}>
      {body()}
    </GridsV2Frame>
  ) : (
    <Workspace
      sidebar={
        <Nav
          title="Grids"
          icon="table"
          groups={[
            {
              items: [
                { label: t().overview, icon: "arrow-left", href: GRIDS_V2_BASE },
                { label: t().bases, icon: "trash", current: true, href: v2Paths.trashBases() },
              ],
            },
          ]}
        />
      }
    >
      {body()}
    </Workspace>
  );
}
