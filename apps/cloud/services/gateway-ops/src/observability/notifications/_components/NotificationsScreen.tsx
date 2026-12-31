import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Chip,
  confirm,
  Dialog,
  Empty,
  Facts,
  Failed,
  Field,
  FilterBar,
  Icon,
  Illustration,
  Input,
  type NavProps,
  Notice,
  Pane,
  StatusRow,
  Table,
  Tabs,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { gatewayOpsMessages } from "../../../messages";
import { type KeyCell, KeyCells } from "../../_components/KeyCells";
import { ListSearch } from "../../_components/ListSearch";
import { createTablePages } from "../../_components/table-pages";
import { apiClient } from "../api-client";
import {
  type LegacyState,
  legacyQuery,
  NOTIFICATIONS_PAGE_MAX,
  NOTIFICATIONS_PER_PAGE,
  type NotificationsView,
  notificationsHref,
  type RegistryState,
  registryQuery,
} from "../query";

/** One notification definition an app registered, worded by the server. */
export type DefinitionRow = {
  id: string;
  label: string;
  description: string;
  kind: string;
  app: { id: string; label: string; icon: string };
  recipientKind: string;
  recommended: string[];
  required: string[];
  events: string;
  failures: number;
  lastSeen: string;
  active: boolean;
};

/** One notification sent before the delivery pipeline. */
export type LegacyRow = {
  id: string;
  status: "sent" | "pending" | "error";
  recipient: string;
  subject: string;
  sentBy: string | null;
  created: string;
  error: string | null;
};

/** The open earlier notification, read on its own: its content too, for editing. */
export type OpenedNotification = LegacyRow & { content: string };

export type NotificationsScreenProps = {
  nav: NavProps;
  view: NotificationsView;
  apps: { id: string; label: string }[];
  page: number;
  registry: { state: RegistryState; rows: DefinitionRow[]; total: number; cells: KeyCell[] } | null;
  legacy: {
    state: LegacyState;
    rows: LegacyRow[];
    total: number;
    cells: KeyCell[];
    pendingSystem: number;
    /** With a search: its hits and how many of them failed or wait. */
    searchFacts: string[];
  } | null;
  /** The earlier notification open beside the list (`notification=<id>`) … */
  open: string | null;
  /** … as the server read it; null when there is none with that id. */
  opened: OpenedNotification | null;
};

type NotificationPage = { page: number; total: number; hasMore: boolean } & (
  | { view: "registry"; items: DefinitionRow[] }
  | { view: "legacy"; items: LegacyRow[] }
);

const CHANNEL_ICON: Record<string, string> = { email: "mail", browser: "browser", push: "device-mobile", chat: "message" };

/**
 * Notifications on v2: the definitions apps register and the notifications sent before the delivery pipeline. The
 * deliveries themselves are runs. Each view is one address; a filter is a new address.
 */
export default function NotificationsScreen(props: NotificationsScreenProps) {
  const locale = useLocale();
  const t = () => gatewayOpsMessages.resolve([locale()]).t;
  const toast = useToast();
  const number = (value: number) => value.toLocaleString(locale());
  const definitions = createMemo(() => registryQuery(locale(), props.apps));
  const earlier = createMemo(() => legacyQuery(locale()));
  const goRegistry = (next: RegistryState) =>
    void swapPage(notificationsHref("registry", definitions().serialize(next)), { replace: true });
  const goLegacy = (next: LegacyState) => void swapPage(notificationsHref("legacy", earlier().serialize(next)), { replace: true });
  const searchFor = (text: string) => {
    const value = text.trim() || undefined;
    if (props.registry) goRegistry({ ...props.registry.state, search: value });
    if (props.legacy) goLegacy({ ...props.legacy.state, search: value });
  };
  const [denied, setDenied] = createSignal(false);
  const hasMore = (page: number, total: number) => page < NOTIFICATIONS_PAGE_MAX && page * NOTIFICATIONS_PER_PAGE < total;
  const total = props.registry?.total ?? props.legacy?.total ?? 0;
  const initial: NotificationPage = {
    page: props.page,
    total,
    hasMore: hasMore(props.page, total),
    ...(props.registry ? { view: "registry", items: props.registry.rows } : { view: "legacy", items: props.legacy?.rows ?? [] }),
  };
  const { pages, paging } = createTablePages<NotificationPage>(initial, async (page, signal) => {
    const state = props.registry?.state ?? props.legacy?.state;
    const response = await apiClient.admin.rows.$get(
      {
        query: {
          tab: props.view,
          page: String(page),
          q: state?.search,
          status: state?.filters.status,
          app: props.registry?.state.filters.app?.join(",") || undefined,
        },
      },
      { init: { signal } },
    );
    if (!signal.aborted && [401, 403].includes(response.status)) setDenied(true);
    if (!response.ok) throw new Error(t().apiOperationFailed);
    const result = await response.json();
    if (!("view" in result) || result.view !== props.view || result.page !== page) throw new Error(t().apiOperationFailed);
    return { ...result, hasMore: hasMore(page, result.total) };
  });
  const rows = createMemo(() => {
    const seen = new Set<string>();
    const registry: DefinitionRow[] = [];
    const legacy: (LegacyRow & { page: number })[] = [];
    for (const page of pages()) {
      if (page.view === "registry") {
        for (const row of page.items) {
          if (!seen.has(row.id)) registry.push(row);
          seen.add(row.id);
        }
      } else {
        for (const row of page.items) {
          if (!seen.has(row.id)) legacy.push({ ...row, page: page.page });
          seen.add(row.id);
        }
      }
    }
    return { registry, legacy, total: pages().at(-1)?.total ?? total };
  });
  const searchHref = () =>
    props.registry
      ? notificationsHref("registry", definitions().serialize(props.registry.state))
      : notificationsHref("legacy", earlier().serialize(props.legacy?.state ?? earlier().reset()));

  /** The earlier notifications' address on this page, with one of them open or none. */
  const legacyHref = (extra: { open?: string | null; page?: number } = {}) => {
    const href = notificationsHref("legacy", earlier().serialize(props.legacy?.state ?? earlier().reset()), extra.page ?? props.page);
    return extra.open ? `${href}&notification=${encodeURIComponent(extra.open)}` : href;
  };
  const opened = () => props.opened;

  const channel = (name: string, required: boolean) => (
    <Chip icon={required ? "lock" : (CHANNEL_ICON[name] ?? "send")}>
      {name === "email" ? t().email : name === "browser" ? t().browser : name}
    </Chip>
  );

  // ── Earlier notifications: send again, edit, read the error ────────────────────────────────────────────────────
  const [editing, setEditing] = createSignal<OpenedNotification | null>(null);
  const [draft, setDraft] = createSignal({ recipient: "", subject: "", content: "" });
  const [failure, setFailure] = createSignal<string | null>(null);
  const resend = mutation.create({
    mutation: async (row: LegacyRow, { abortSignal }) => {
      const response = await apiClient[":id"].resend.$post({ param: { id: row.id } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(t().notSent);
      toast(t().notificationResent, { status: "ok" });
      await refreshCurrentPath();
    },
  });
  const send = async (row: LegacyRow) => {
    const pending = row.status === "pending";
    const agreed = await confirm({
      title: pending ? t().sendNotificationTitle : t().resendNotificationTitle,
      description: t().sendNotificationConfirm({ resend: !pending, recipient: row.recipient }),
      confirm: pending ? t().send : t().resend,
    });
    if (!agreed) return;
    return resend.mutate(row);
  };
  const edit = (row: OpenedNotification) => {
    setDraft({ recipient: row.recipient, subject: row.subject, content: row.content });
    setFailure(null);
    setEditing(row);
  };
  const update = mutation.create({
    mutation: async (values: { id: string; recipient: string; subject: string; content: string }, { abortSignal }) => {
      const { id, ...json } = values;
      const response = await apiClient[":id"].$patch({ param: { id }, json }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(t().updateNotificationFailed);
      toast(t().notificationUpdated, { status: "ok" });
      await refreshCurrentPath();
    },
    onError: () => setFailure(t().updateNotificationFailed),
  });
  const save = () => {
    const row = editing();
    if (!row) return;
    const values = { recipient: draft().recipient.trim(), subject: draft().subject.trim(), content: draft().content };
    if (!values.recipient || !values.subject || !values.content.trim()) {
      setFailure(t().updateNotificationFailed);
      return;
    }
    setFailure(null);
    return update.mutate({ id: row.id, ...values });
  };
  const sendPending = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const response = await apiClient["pending-system"]["send-all"].$post(undefined, { init: { signal: abortSignal } });
      const result = response.ok ? await response.json() : null;
      if (!result || !("sent" in result)) throw new Error(t().notSent);
      toast(t().sentNotifications({ count: result.sent }), { status: result.failed === 0 ? "ok" : "bad" });
      await refreshCurrentPath();
    },
  });
  const sendAllPending = async () => {
    const count = props.legacy?.pendingSystem ?? 0;
    const agreed = await confirm({
      title: t().sendAllPendingTitle,
      description: t().sendPendingConfirm({ count }),
      confirm: t().sendNotificationCount({ count }),
    });
    if (!agreed) return;
    return sendPending.mutate();
  };

  const statusChip = (status: LegacyRow["status"]) =>
    status === "sent" ? (
      <Chip status="ok">{t().sent}</Chip>
    ) : status === "error" ? (
      <Chip status="bad">{t().failed}</Chip>
    ) : (
      <Chip icon="clock">{t().pending}</Chip>
    );

  const searchField = () => <ListSearch label={t().search} href={searchHref()} onSearch={searchFor} />;

  const content = () => (
    <AdminWorkspace
      nav={props.nav}
      detail={props.view === "legacy" && props.open ? 440 : undefined}
      head={
        <Bar
          start={
            <Tabs
              label={t().notificationView}
              items={[
                {
                  label: t().registryView,
                  icon: "list-details",
                  href: notificationsHref("registry", new URLSearchParams()),
                  current: props.view === "registry",
                },
                {
                  label: t().legacyView,
                  icon: "mail",
                  href: notificationsHref("legacy", new URLSearchParams()),
                  current: props.view === "legacy",
                },
              ]}
            />
          }
          end={
            <Show when={props.legacy && props.legacy.pendingSystem > 0}>
              <Button icon="send" mutation={sendPending} failed={t().notSent} action={() => void sendAllPending()}>
                {t().sendNotificationCount({ count: props.legacy?.pendingSystem ?? 0 })}
              </Button>
            </Show>
          }
        />
      }
    >
      <Pane.Split>
        <Pane
          label={props.view === "registry" ? t().registeredNotificationKinds : t().legacyEmailEntries}
          scrollKey={`gateway-ops-notifications-${props.view}`}
          status={
            <>
              <Show when={props.registry}>
                {(registry) => (
                  <FilterBar
                    history="manual"
                    statements="below"
                    search={searchField()}
                    query={definitions()}
                    state={registry().state}
                    onChange={(next) => goRegistry(next)}
                    base={definitions().reset()}
                    icons={{ status: "circle-check", app: "apps" }}
                  />
                )}
              </Show>
              <Show when={props.legacy}>
                {(legacy) => (
                  <FilterBar
                    history="manual"
                    statements="below"
                    search={searchField()}
                    query={earlier()}
                    state={legacy().state}
                    onChange={(next) => goLegacy(next)}
                    base={earlier().reset()}
                    icons={{ status: "circle-dashed" }}
                  />
                )}
              </Show>
              <StatusRow
                lead={
                  props.registry
                    ? t().definitionsCount({ count: number(rows().registry.length), total: number(rows().total) })
                    : t().entriesCount({ count: number(rows().legacy.length), total: number(rows().total) })
                }
                facts={(props.legacy?.searchFacts ?? []).map((fact) => ({ after: fact }))}
              />
            </>
          }
          above={<Show when={props.registry}>{(registry) => <KeyCells cells={registry().cells} />}</Show>}
        >
          <Show when={props.registry}>
            {(registry) => (
              <>
                <Table
                  virtual={{ lines: 2 }}
                  label={t().registeredNotificationKinds}
                  rows={rows().registry}
                  paging={paging}
                  rowKey={(row) => row.id}
                  sticky
                  empty={
                    registry().state.search
                      ? {
                          illustration: <Illustration name="filter" />,
                          text: t().noMatchingRegisteredNotifications,
                          inlineAction: {
                            label: t().clear,
                            href: notificationsHref("registry", new URLSearchParams()),
                            onNavigate: () => goRegistry(definitions().reset()),
                          },
                        }
                      : { illustration: <Illustration name="welcome" />, text: t().noRegisteredDefinitions }
                  }
                  phone={(row) => ({
                    lines: [row.label, [row.app.label, row.kind].join(" · ")],
                    time: row.lastSeen,
                    marks: row.active ? <Chip status="ok">{t().active}</Chip> : <Chip icon="archive">{t().inactive}</Chip>,
                  })}
                  columns={[
                    {
                      title: t().notification,
                      width: { min: 240, default: 360 },
                      cell: (row) => ({ lines: [row.label, row.description || row.kind] }),
                    },
                    {
                      title: t().app,
                      width: { min: 110, default: 150 },
                      // k2b-ui gap: a table cell has no mark (object symbol in its colour) beside text that may be cut
                      cell: (row) => (
                        <>
                          <Icon name={row.app.icon} /> {row.app.label}
                        </>
                      ),
                      drop: true,
                    },
                    {
                      title: t().recommended,
                      width: { min: 140, default: 200 },
                      cell: (row) => (
                        <>
                          {row.required.map((name) => channel(name, true))}
                          {row.recommended.filter((name) => !row.required.includes(name)).map((name) => channel(name, false))}
                          {row.recommended.length + row.required.length === 0 ? "—" : null}
                        </>
                      ),
                      drop: true,
                    },
                    { title: t().events7d, width: { min: 100, default: 131 }, align: "end", cell: (row) => row.events },
                    {
                      title: t().failures7d,
                      width: { min: 100, default: 110 },
                      align: "end",
                      cell: (row) => (row.failures > 0 ? <Chip status="bad">{number(row.failures)}</Chip> : "—"),
                      drop: true,
                    },
                    { title: t().lastSeenLabel, width: { min: 120, default: 140 }, cell: (row) => row.lastSeen, drop: true },
                    {
                      title: t().state,
                      width: { min: 110, default: 120 },
                      cell: (row) => (row.active ? <Chip status="ok">{t().active}</Chip> : <Chip icon="archive">{t().inactive}</Chip>),
                    },
                  ]}
                />
              </>
            )}
          </Show>
          <Show when={props.legacy}>
            {(legacy) => (
              <>
                <KeyCells cells={legacy().cells} />
                <Table
                  virtual={{ lines: 2 }}
                  label={t().legacyEmailEntries}
                  rows={rows().legacy}
                  paging={paging}
                  rowKey={(row) => row.id}
                  sticky
                  current={props.open ?? undefined}
                  open={(row) => ({ href: legacyHref({ open: row.id, page: row.page }) })}
                  empty={
                    legacy().state.search || legacy().state.filters.status
                      ? {
                          illustration: <Illustration name="filter" />,
                          text: t().noMatchingLegacyNotifications,
                          inlineAction: {
                            label: t().clear,
                            href: notificationsHref("legacy", new URLSearchParams()),
                            onNavigate: () => goLegacy(earlier().reset()),
                          },
                        }
                      : { illustration: <Illustration name="inbox" />, text: t().noLegacyNotifications }
                  }
                  phone={(row) => ({ lines: [row.subject, row.recipient], time: row.created, marks: statusChip(row.status) })}
                  columns={[
                    { title: t().subject, width: { min: 240, default: 380 }, cell: (row) => ({ lines: [row.subject, row.recipient] }) },
                    { title: t().status, width: { min: 130, default: 153 }, cell: (row) => statusChip(row.status) },
                    { title: t().sentBy, width: { min: 120, default: 160 }, cell: (row) => row.sentBy ?? t().system, drop: true },
                    { title: t().created, width: { min: 130, default: 168 }, cell: (row) => row.created },
                  ]}
                />
              </>
            )}
          </Show>
        </Pane>
        <Show when={props.view === "legacy" && props.open}>
          <Pane
            detail
            label={opened()?.subject ?? t().legacyEmailEntries}
            back={{ label: t().legacyEmailEntries, href: legacyHref() }}
            head={
              <Bar
                start={<Text type="lead">{opened()?.subject ?? t().legacyEmailEntries}</Text>}
                end={<Button variant="ghost" icon="x" closes label={t().close} href={legacyHref()} />}
              />
            }
          >
            <Show
              when={opened()}
              fallback={
                <Empty
                  illustration={<Illustration name="missing" />}
                  text={t().notificationNotFound}
                  inlineAction={{ label: t().legacyEmailEntries, href: legacyHref() }}
                />
              }
            >
              {(row) => (
                <>
                  <Show when={row().error}>
                    {(error) => (
                      <Notice tone="bad" title={t().notificationError}>
                        {error()}
                      </Notice>
                    )}
                  </Show>
                  <Facts
                    items={[
                      { label: t().status, value: statusChip(row().status) },
                      { label: t().recipient, value: row().recipient, mono: true, copy: row().recipient },
                      { label: t().subject, value: row().subject },
                      { label: t().sentBy, value: row().sentBy ?? t().system },
                      { label: t().created, value: row().created },
                    ]}
                  />
                  <Bar
                    end={
                      <>
                        <Button icon="pencil" onClick={() => edit(row())}>
                          {t().edit}
                        </Button>
                        <Button icon="send" mutation={resend} failed={t().notSent} action={() => void send(row())}>
                          {row().status === "pending" ? t().send : t().resend}
                        </Button>
                      </>
                    }
                  />
                </>
              )}
            </Show>
          </Pane>
        </Show>
      </Pane.Split>
      <Dialog
        title={t().editNotification}
        open={editing() !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        foot={
          <>
            <Button onClick={() => setEditing(null)}>{t().cancel}</Button>
            <Button icon="device-floppy" mutation={update} failed={false} action={() => void save()}>
              {t().save}
            </Button>
          </>
        }
      >
        <Field label={t().recipient} error={failure() ?? undefined}>
          <Input type="email" value={draft().recipient} onInput={(value) => setDraft({ ...draft(), recipient: value })} />
        </Field>
        <Field label={t().subject}>
          <Input value={draft().subject} onInput={(value) => setDraft({ ...draft(), subject: value })} />
        </Field>
        <Field label={t().contentHtml}>
          <Input multiline value={draft().content} onInput={(value) => setDraft({ ...draft(), content: value })} />
        </Field>
      </Dialog>
    </AdminWorkspace>
  );

  return (
    <Show
      when={!denied()}
      fallback={
        <AdminWorkspace nav={props.nav}>
          <Pane label={t().notificationView}>
            <Failed text={t().apiAccessDenied} onRetry={() => void refreshCurrentPath()} />
          </Pane>
        </AdminWorkspace>
      }
    >
      {content()}
    </Show>
  );
}
