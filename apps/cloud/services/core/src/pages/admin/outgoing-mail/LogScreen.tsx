import type { AdminMailApp, AdminMailRecord, MailPage, MailRetention, MailStatus } from "@k2b/cloud/contracts";
import { formatBytes, principalLabel } from "@k2b/cloud/shared";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { createNavigation } from "@k2b/ssr/nav";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Chip,
  Dialog,
  Facts,
  Failed,
  FilterBar,
  Illustration,
  Loading,
  type NavProps,
  Notice,
  Pane,
  Prose,
  Row,
  Section,
  StatusRow,
  Table,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import StateWord from "../_area/StateWord";
import { type LogState, logFilter, logHref, logQuery, statusLabel } from "./log-query";
import { outgoingMailMessages } from "./messages";
import RetentionDialog from "./RetentionDialog";
import { api } from "./shared";

export const SEND_LOG_PAGE_SIZE = 25;
type Content = { purged: true; contentPurgedAt: string } | { purged: false; text: string | null; html: string | null };
const STATUS: Record<MailStatus, "ok" | "warn" | "bad" | undefined> = {
  queued: undefined,
  sending: undefined,
  sent: "ok",
  failed: "bad",
  bounced: "warn",
  cancelled: undefined,
};

/** The state of a mail: failed and bounced as a toned chip, every other state as quiet words (colour only for problems). */
const MailChip = (props: { status: MailStatus }) => {
  const locale = useLocale();
  const label = () => statusLabel(props.status, outgoingMailMessages.resolve([locale()]).t);
  const tone = () => STATUS[props.status];
  return (
    <Show when={tone() === "ok" ? undefined : tone()} fallback={<StateWord>{label()}</StateWord>}>
      {(status) => <Chip status={status()}>{label()}</Chip>}
    </Show>
  );
};

const errorText = async (response: { json: () => Promise<unknown> }, fallback: string) => {
  const body = await response.json().catch(() => null);
  return body && typeof body === "object" && "message" in body && typeof body.message === "string" ? body.message : fallback;
};

export type LogScreenProps = {
  nav: NavProps;
  apps: Pick<AdminMailApp, "appId" | "name">[];
  state: LogState;
  page: MailPage<AdminMailRecord>;
  retention: MailRetention;
  /** The open message from the address, read by the server. */
  message: AdminMailRecord | null;
  /** The reader's time zone, so the server and the browser word times alike. */
  timeZone: string;
};

/**
 * The send log of Outgoing mail on v2: filter statements for app, state and recipient in the address, newest mail
 * first, drawn only where in view and loaded on as the end comes near, and the open message beside it with its details,
 * its text on request, and cancelling.
 */
export default function LogScreen(props: LogScreenProps) {
  const locale = useLocale();
  const t = () => outgoingMailMessages.resolve([locale()]).t;
  /** The first recipients and "+n" for the rest, so 48 recipients never make a wall of addresses. */
  const recipientsShort = (to: readonly string[], shown = 1) =>
    `${to.slice(0, shown).join(", ")}${to.length > shown ? ` ${t().moreRecipients({ count: to.length - shown })}` : ""}`;
  const toast = useToast();
  const querySpec = createMemo(() => logQuery(locale(), props.apps));
  const [state, setState] = createSignal(props.state);
  const [retention, setRetention] = createSignal(props.retention);
  const [retentionOpen, setRetentionOpen] = createSignal(false);
  const [record, setRecord] = createSignal(props.message);
  const [contentRequest, setContentRequest] = createSignal<string | null>(null);
  const [readIntent, setReadIntent] = createSignal<"confirm" | "replace">("confirm");
  const busy = () => contentQuery.loading() || cancelMutation.loading() || cancelBatchMutation.loading();
  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short", timeZone: props.timeZone }).format(new Date(iso));
  const appName = (appId: string) => props.apps.find((app) => app.appId === appId)?.name ?? appId;

  const navigation = createNavigation({
    source: state,
    setSource: setState,
    href: (next) => logHref(querySpec(), next, props.message?.id),
    ready: (): boolean => currentSource(),
    error: (): Error | null => pages.error(),
  });
  navigation.follow((url) => querySpec().parse(url.searchParams).state);
  const pages = query.createInfinite<LogState, MailPage<AdminMailRecord> & { source: LogState }, string>({
    source: state,
    // Rolling back a failed filter keeps the last page until the person retries.
    enabled: () => !navigation.failed(),
    initial: { source: props.state, pages: [{ ...props.page, source: props.state }] },
    loadPage: async (current, { cursor, abortSignal, cause }) => {
      if (cause.type === "source") setReadIntent("replace");
      const filter = logFilter(current);
      const response = await api.messages.$get(
        {
          query: {
            ...(filter.app ? { app: filter.app } : {}),
            ...(filter.status ? { status: filter.status[0] } : {}),
            ...(filter.recipient ? { recipient: filter.recipient } : {}),
            limit: String(SEND_LOG_PAGE_SIZE),
            ...(cursor ? { cursor } : {}),
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await errorText(response, t().logFailed));
      return { ...((await response.json()) as MailPage<AdminMailRecord>), source: current };
    },
    getNextCursor: (page) => page.nextCursor,
  });
  const page = () => ({ ...props.page, ...pages.pages().at(-1), items: pages.pages().flatMap((page) => page.items) });
  const loading = () => pages.loading() || pages.refreshing();
  const readFailed = createMemo<boolean>((failed) => Boolean(pages.error()) || (pages.refreshing() && failed), false);
  const failed = createMemo<string | null>((message) => pages.error()?.message ?? (readFailed() ? message : null), null);
  const currentSource = () => pages.pages()[0]?.source === state();
  const sourceFailed = () => navigation.failed() || (!currentSource() && pages.error());
  const change = (next: LogState) => navigation.navigate(next, { replace: true });
  const load = (quiet = false) => {
    setReadIntent(quiet ? "confirm" : "replace");
    return pages.refresh();
  };

  const contentQuery = query.create({
    source: contentRequest,
    enabled: () => contentRequest() !== null,
    load: async (id, { abortSignal }): Promise<{ id: string; value: Content } | null> => {
      if (!id) return null;
      const response = await api.messages[":id"].content.$get({ param: { id } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await errorText(response, t().contentFailed));
      return { id, value: (await response.json()) as Content };
    },
  });
  const content = () => (contentQuery.data()?.id === record()?.id ? contentQuery.data()?.value : undefined);
  const contentReadFailed = createMemo<boolean>((failed) => Boolean(contentQuery.error()) || (contentQuery.refreshing() && failed), false);
  const contentError = createMemo<string | null>(
    (message) => contentQuery.error()?.message ?? (contentReadFailed() ? message : null),
    null,
  );
  const contentLoading = () => (contentQuery.loading() || contentQuery.refreshing()) && !(content() && contentReadFailed());
  const showContent = () => {
    const id = record()?.id;
    if (!id) return;
    if (contentRequest() === id) void contentQuery.refresh();
    else setContentRequest(id);
  };
  const cancelMutation = mutation.create({
    onBefore: () => ({ intent: { record: record() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      const current = intent.record;
      if (
        !current ||
        !(await Dialog.confirm({
          title: t().cancelTitle,
          description: t().cancelConfirm({ subject: current.subject }),
          confirm: t().cancelMail,
          danger: true,
        }))
      )
        return;

      const response = await api.messages[":id"].cancel.$post({ param: { id: current.id } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await errorText(response, t().cancelFailed));
      setRecord((await response.json()) as AdminMailRecord);
      toast(t().cancelDone, { status: "ok" });
      void load(true);
    },
  });
  const cancel = async () => cancelMutation.mutate();
  const [batchCancelled, setBatchCancelled] = createSignal(false);
  const cancelBatchMutation = mutation.create({
    onBefore: () => ({ intent: { record: record() } }),
    mutation: async ([batchId]: [batchId: string], { abortSignal, intent }) => {
      const agreed = await Dialog.confirm({
        title: t().cancelBatch,
        description: t().cancelBatchConfirm({ subject: intent.record?.subject ?? "" }),
        confirm: t().cancelBatch,
        danger: true,
      });
      if (!agreed) return;

      const response = await api.batches[":batchId"].cancel.$post({ param: { batchId } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await errorText(response, t().cancelBatchFailed));
      const { cancelled } = (await response.json()) as { cancelled: number };
      setBatchCancelled(true);
      toast(cancelled === 0 ? t().cancelBatchEmpty : t().cancelBatchDone({ count: cancelled }), { status: "ok" });
      const current = intent.record;
      const fresh = current
        ? await api.messages[":id"].$get({ param: { id: current.id } }, { init: { signal: abortSignal } }).catch(() => undefined)
        : undefined;
      if (fresh?.ok) setRecord((await fresh.json()) as AdminMailRecord);
      void load(true);
    },
  });
  const cancelBatch = async (batchId: string) => cancelBatchMutation.mutate([batchId]);
  const purged = () => !!record()?.contentPurgedAt || content()?.purged === true;
  const body = () => {
    const value = content();
    return value && !value.purged ? value : undefined;
  };
  const facts = (r: AdminMailRecord) => [
    { label: t().app, value: appName(r.appId) },
    { label: t().profile, value: r.profile, mono: true },
    { label: t().recipients, value: recipientsShort(r.to, 3) },
    { label: t().created, value: time(r.createdAt) },
    ...(r.sentAt ? [{ label: t().sentAt, value: time(r.sentAt) }] : []),
    { label: t().attempts, value: String(r.attempts) },
    ...(r.actor
      ? [
          {
            label: t().actor,
            value: principalLabel({ principal: { type: "user", userId: r.actor.id }, displayName: r.actor.name }, locale()),
          },
        ]
      : []),
    ...(r.batchId ? [{ label: t().batch, value: r.batchId, mono: true, copy: r.batchId }] : []),
    ...(r.ref ? [{ label: t().reference, value: `${r.ref.scope}:${r.ref.id}`, mono: true }] : []),
    ...(r.error ? [{ label: t().error, value: r.error }] : []),
    ...(r.response ? [{ label: t().response, value: r.response, mono: true }] : []),
  ];
  const filtered = () => !!(state().filters.app || state().filters.status || state().search);

  return (
    <AdminWorkspace
      nav={props.nav}
      // a detail column only while something is open: no empty half (identity rule 5)
      detail={record() ? 420 : undefined}
    >
      <Pane.Split>
        <Pane
          label={t().sendLog}
          // the list keeps its ideal width beside an open entry and takes the room while none is open (identity rule 5)
          width={record() ? { min: 420, default: 640 } : undefined}
          scrollKey="admin-outgoing-mail-log"
          // no head row of actions alone: the retention ends the log's title row, and while no filter is set "+ Filter"
          // stands before it ("3 Mails … + Filter Aufbewahrung"); set filters take a row under it
          head={
            <Bar
              end={
                <Button icon="history" onClick={() => setRetentionOpen(true)}>
                  {t().retention}
                </Button>
              }
            />
          }
          status={
            <>
              <FilterBar history="manual" query={querySpec()} state={state()} onChange={change} />
              {/* k2b-ui gap: the hero band comes with DP; until then the log's size is the statement, the retention is
                  the Retention dialog's to tell */}
              <StatusRow lead={currentSource() ? t().mailCount({ count: page().total ?? page().items.length }) : "—"} loading={loading()} />
            </>
          }
        >
          <Show when={currentSource() && failed()}>
            {(message) => (
              <Notice tone="bad" title={t().logFailed} actions={[{ label: t().retry, icon: "refresh", onClick: () => void load() }]}>
                {message()}
              </Notice>
            )}
          </Show>
          <Show
            when={!sourceFailed()}
            fallback={
              <Failed text={failed() ?? t().logFailed} onRetry={() => (navigation.failed() ? navigation.failed()?.retry() : void load())} />
            }
          >
            <Table
              label={t().sendLog}
              rows={page().items}
              loading={
                loading() && ((readIntent() === "replace" && !readFailed()) || !currentSource()) && page().items.length
                  ? { rows: page().items.length, lines: 1 }
                  : false
              }
              rowKey={(row) => row.id}
              // the log grows without end: only the rows in view are drawn, and the next page loads before the end; the
              // place belongs to the filter the shown pages were read for
              virtual={{ restoreKey: `admin-outgoing-mail-log:${logHref(querySpec(), pages.pages()[0]?.source ?? state())}` }}
              paging={pages}
              current={record()?.id}
              open={(row) => ({ href: logHref(querySpec(), state(), row.id) })}
              empty={
                filtered()
                  ? { illustration: <Illustration name="filter" />, text: t().noMatches }
                  : { illustration: <Illustration name="inbox" />, text: t().noMailDescription }
              }
              phone={(row) => ({
                lines: [row.subject, `${statusLabel(row.status, t())} · ${time(row.createdAt)}`],
              })}
              columns={[
                {
                  title: t().message,
                  width: { min: 160, default: 200 },
                  // one line per row (identity rule 4): the subject; recipients, app and profile have their own place
                  cell: (row) => row.subject,
                },
                // three columns fit beside an open message at 1024; recipients, app and profile stand in its facts
                // a date is never cut: its column is as wide as "24.11.2026, 09:00"
                { title: t().created, width: { min: 140, default: 140 }, drop: true, cell: (row) => time(row.createdAt) },
                { title: t().statusLabel, width: { min: 120, default: 130 }, cell: (row) => <MailChip status={row.status} /> },
              ]}
            />
          </Show>
        </Pane>
        {record() ? (
          <Pane
            detail
            label={record()!.subject}
            back={{ label: t().sendLog, href: logHref(querySpec(), state()) }}
            head={
              <Bar
                start={<Text type="body">{record()!.subject}</Text>}
                end={<Button variant="ghost" icon="x" closes label={t().close} href={logHref(querySpec(), state())} />}
              />
            }
            status={
              <Bar
                start={<MailChip status={record()!.status} />}
                end={
                  <>
                    <Show when={record()!.status === "queued"}>
                      <Button
                        icon="mail-x"
                        disabled={busy()}
                        mutation={cancelMutation}
                        failed={(error) => error.message}
                        action={() => void cancel()}
                      >
                        {t().cancelMail}
                      </Button>
                    </Show>
                    <Show when={!batchCancelled() && record()!.batchId}>
                      {(batchId) => (
                        <Button
                          variant="text"
                          disabled={busy()}
                          mutation={cancelBatchMutation}
                          failed={(error) => error.message}
                          action={() => void cancelBatch(batchId())}
                        >
                          {t().cancelBatch}
                        </Button>
                      )}
                    </Show>
                  </>
                }
              />
            }
          >
            <Section icon="list-details" title={t().detailsSection}>
              <Facts items={facts(record()!)} />
            </Section>
            <Show when={record()!.failures.length}>
              <Section icon="alert-triangle" title={t().failuresSection} count={record()!.failures.length}>
                <For each={record()!.failures}>{(failure) => <Row lines={[failure.recipient, failure.reason]} icon="user-x" />}</For>
              </Section>
            </Show>
            <Show when={record()!.attachments.length}>
              <Section icon="paperclip" title={t().attachmentsSection} summary={t().attachmentsHint}>
                <For each={record()!.attachments}>
                  {(attachment) => (
                    <Row
                      lines={[
                        attachment.filename,
                        `${attachment.contentType} · ${formatBytes(attachment.size, { locale: locale() })}`,
                        `SHA-256 ${attachment.sha256}`,
                      ]}
                      icon="file"
                    />
                  )}
                </For>
              </Section>
            </Show>
            <Section
              icon="eye"
              title={t().contentSection}
              summary={record()!.carriesAccess ? undefined : t().contentHint}
              actions={
                !body() && !purged() && !record()!.carriesAccess
                  ? [{ label: t().showContent, icon: "eye", onClick: () => void showContent(), disabled: busy() }]
                  : undefined
              }
            >
              <Show when={contentError()}>
                {(message) => (
                  <Notice tone="bad" actions={[{ label: t().retry, icon: "refresh", onClick: showContent }]}>
                    {message()}
                  </Notice>
                )}
              </Show>
              <Show
                when={record()!.carriesAccess}
                fallback={
                  <Show when={purged()}>
                    <Text muted>{t().contentPurged}</Text>
                  </Show>
                }
              >
                <Text muted>{purged() ? t().contentAccessPurged : t().contentAccess}</Text>
              </Show>
              <Show when={contentLoading()}>
                {/* k2b-ui gap: Prose has no loading shape; the first body has no known text/HTML shape yet. */}
                <Show when={!body() || body()?.text}>
                  <Loading rows={1} lines={1} />
                </Show>
              </Show>
              <Show when={!contentLoading() && body()?.text}>{(text) => <Prose>{text()}</Prose>}</Show>
              <Show when={body()}>
                {(value) => (
                  <>
                    {/* k2b-ui gap: no code view in v2; the HTML source shows as reading text. */}
                    <Show when={value().html}>
                      {(html) => (
                        <Facts loading={contentLoading()} items={[{ label: t().htmlSource, value: html(), mono: true, copy: html() }]} />
                      )}
                    </Show>
                  </>
                )}
              </Show>
            </Section>
          </Pane>
        ) : undefined}
      </Pane.Split>
      <RetentionDialog open={retentionOpen()} retention={retention()} onClose={() => setRetentionOpen(false)} onSaved={setRetention} />
    </AdminWorkspace>
  );
}
