import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { swapPage } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Band,
  Bar,
  Button,
  Chip,
  Facts,
  HeadSearch,
  Illustration,
  Inline,
  Menu,
  type NavProps,
  Notice,
  Pane,
  type Status,
  Table,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { apiClient } from "../../../api/client";
import { contactDirectoryMessages } from "../../../contact-directory-messages";
import { usesContactDirectoryDefaults } from "../../../contact-directory-settings";
import type { ContactDirectoryAdminView } from "../../../service/contact-directory";
import { ADMIN_PAGE_SIZE, mailboxRows } from "../../admin-rows";
import { mailPageMessages } from "../../pages-messages";
import { readApiError } from "../api-response";
import { openMailContactDirectoryDialog } from "../MailContactDirectoryDialog";
import { mailSettingsMessages } from "../mail-settings-messages";
import { repairMailboxAccess } from "../mailbox-access-repair";
import { createAdminPages, MailAdminAccessLost } from "./mail-admin-pages";

/** Mail's colour (its app accent), the colour of a mailbox wherever administration shows one. */

/** One mailbox as the table shows it; initial and subsequent batches use the same presentation. */
export type MailAdminMailboxRow = {
  id: string;
  name: string;
  /** The health as a dot and a word; no status for a paused mailbox. */
  health: { label: string; status?: Status };
  /** The last sync: a relative time for the cell, the full time for its tooltip. */
  sync: { text: string; title: string; iso: string } | null;
  administrators: number;
  people: number;
  /** The logical size, formatted; `null` before the first reconciliation. */
  storage: string | null;
  attention: number;
};

export type MailAdminMailboxesProps = {
  nav: NavProps;
  dateConfig: DateContext;
  cursor: string | null;
  rows: MailAdminMailboxRow[];
  /** The key figures; `null` where their source could not be loaded. */
  figures: {
    mailboxes: number | null;
    withoutAdministrator: number | null;
    attention: number | null;
    storage: { value: string; meta: string } | null;
  };
  contactDirectory: ContactDirectoryAdminView | null;
  /** What could not be loaded, worded for the page; the rest of the page stays. */
  failure: string | null;
  query: string;
  nextCursor: string | null;
};

const listHref = (params: { q?: string; cursor?: string | null }) => {
  const query = new URLSearchParams();
  if (params.q) query.set("q", params.q);
  if (params.cursor) query.set("cursor", params.cursor);
  return query.size ? `/admin/mail?${query}` : "/admin/mail";
};

/**
 * Cloud administration › Mail › Mailboxes on v2, after the home recipe and filtered-table: four key figures, then
 * one row per mailbox with its health, last sync, access, storage and what needs attention, and the access repair as
 * the row's one action; the contact directory is one setting at the end. No message content shows here.
 */
export default function MailAdminMailboxes(props: MailAdminMailboxesProps) {
  const locale = useLocale();
  const t = createMemo(() => mailPageMessages.resolve([locale()]).t);
  const settings = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  const directoryText = createMemo(() => contactDirectoryMessages.resolve([locale()]).t);
  const source = listHref({ q: props.query, cursor: props.cursor });
  const { rows, paging, denied } = createAdminPages(
    source,
    props,
    (row) => row.id,
    async (cursor, signal) => {
      const response = await apiClient.admin.operations.$get(
        { query: { q: props.query || undefined, cursor: cursor ?? props.cursor ?? undefined, limit: String(ADMIN_PAGE_SIZE) } },
        { init: { signal } },
      );
      if ([401, 403].includes(response.status)) return null;
      if (!response.ok) throw new Error(t().partialAdminError);
      const page = await response.json();
      return { rows: mailboxRows(page.mailboxes, locale(), props.dateConfig), nextCursor: page.nextCursor };
    },
  );
  const toast = useToast();
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const [directory, setDirectory] = createSignal(props.contactDirectory);

  const repair = mutation.create<void, { id: string; name: string }>({
    mutation: (row) => repairMailboxAccess({ mailboxId: row.id, mailboxName: row.name }, settings(), locale()),
    onError: (error) => toast(error.message, { status: "bad" }),
  });
  const reconcile = mutation.create<void, void>({
    mutation: async (_input, { abortSignal }) => {
      const response = await apiClient.admin.storage.reconcile.$post(undefined, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readApiError(response, settings().failedReconcileStorage));
    },
    onSuccess: () => toast(settings().storageReconciliationQueued, { status: "ok" }),
    onError: (error) => toast(error.message, { status: "bad", retry: () => void reconcile.mutate() }),
  });
  const configureDirectory = async () => {
    const view = directory();
    if (!view) return;
    const saved = await openMailContactDirectoryDialog(view, locale());
    if (saved) setDirectory({ ...view, ...saved, issues: [] });
  };
  const directoryApp = (view: ContactDirectoryAdminView) =>
    view.apps?.find((app) => app.appId === view.config.appId)?.appName ?? view.config.appId;
  const directoryNeedsAttention = (view: ContactDirectoryAdminView) =>
    view.issues.length > 0 || Object.values(view.unreadable ?? {}).some(Boolean);
  // the exceptions of the shown rows, each said once: what needs doing, what does not sync cleanly
  const attention = () => rows().filter((row) => row.attention > 0);
  const trouble = () => rows().filter((row) => row.health.status !== undefined);
  /** The first three names, and how many more. */
  const names = (rows: readonly MailAdminMailboxRow[]) =>
    rows.length === 0
      ? undefined
      : [
          rows
            .slice(0, 3)
            .map((row) => row.name)
            .join(", "),
          rows.length > 3 ? t().andMore({ shown: number(rows.length - 3) }) : undefined,
        ]
          .filter(Boolean)
          .join(" ");
  // the screen's statement (v9's hero), which heads its list: what needs someone, or that every mailbox is managed
  const hero = () =>
    props.figures.mailboxes === 0
      ? t().noMailboxesHero
      : props.figures.withoutAdministrator
        ? t().heroWithoutAdministrator({ count: props.figures.withoutAdministrator, shown: number(props.figures.withoutAdministrator) })
        : t().heroAllManaged({ count: props.figures.mailboxes ?? 0, shown: number(props.figures.mailboxes ?? 0) });
  const search = (text: string) => void swapPage(listHref({ q: text.trim() }), { replace: true });

  const content = () => (
    <AdminWorkspace nav={props.nav}>
      {/* HEAD RULE: no head of the page; the list's head carries its statement, its name search (a symbol until used) and "…" */}
      <Pane
        label={t().adminMailboxes}
        scrollKey="mail-admin-mailboxes"
        head={
          <Bar
            start={<Text type="lead">{hero()}</Text>}
            end={
              <>
                <HeadSearch
                  label={t().searchMailboxesLabel}
                  placeholder={t().searchMailboxesPlaceholder}
                  value={props.query}
                  onKeyDown={(event) => {
                    if (isComposingKey(event)) return;
                    const input = event.currentTarget as HTMLInputElement;
                    if (event.key === "Enter") search(input.value);
                    if (event.key === "Escape" && input.value) {
                      input.value = "";
                      search("");
                    }
                  }}
                />
                <Menu
                  label={t().moreActions}
                  items={[{ label: settings().refreshStorageSnapshot, icon: "refresh", onClick: () => void reconcile.mutate() }]}
                />
              </>
            }
          />
        }
      >
        <Show when={props.failure}>
          {(text) => (
            <Notice tone="bad" title={t().partialAdminError}>
              {text()}
            </Notice>
          )}
        </Show>
        {/* the hero's place (DP's hero band takes it): what needs someone today, then one line of exceptions */}
        <Band label={t().overview}>
          <Text type="meta" muted>
            {[
              names(rows().filter((row) => row.administrators === 0)),
              props.figures.mailboxes === null
                ? undefined
                : t().mailboxesMeta({ shown: number(rows().length), total: number(props.figures.mailboxes) }),
              props.figures.storage ? `${props.figures.storage.value} · ${props.figures.storage.meta}` : undefined,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
          <Show when={attention().length > 0 || trouble().length > 0}>
            <Text>
              <Show when={attention().length > 0}>
                <Text tone="warn" weight="medium">
                  ● {t().exceptionAttention({ count: attention().length, shown: number(attention().length) })}
                </Text>{" "}
                <Text muted>{names(attention())}</Text>
              </Show>
              {"   "}
              <Show when={trouble().length > 0}>
                <Text tone="bad" weight="medium">
                  ● {t().exceptionTrouble({ count: trouble().length, shown: number(trouble().length) })}
                </Text>{" "}
                <Text muted>{names(trouble())}</Text>
              </Show>
            </Text>
          </Show>
        </Band>
        <Show when={props.cursor}>
          <Bar
            start={
              <Button icon="arrow-up" href={listHref({ q: props.query })}>
                {t().fromStart}
              </Button>
            }
          />
        </Show>
        <Table
          virtual={{ restoreKey: source }}
          paging={paging}
          label={t().activeMailboxes}
          rows={rows()}
          rowKey={(row) => row.id}
          // opening a mailbox opens its access, the one thing administration does with it (also on the phone, where
          // the row has no column of deeds)
          open={(row) => ({ onOpen: () => void repair.mutate({ id: row.id, name: row.name }) })}
          empty={
            props.query
              ? {
                  illustration: <Illustration name="search" />,
                  title: t().noMatchTitle({ query: props.query }),
                  text: t().noMatch,
                  inlineAction: {
                    label: t().clearSearchInline,
                    href: "/admin/mail",
                    onNavigate: ({ href }) => swapPage(href, { replace: true }),
                  },
                }
              : { illustration: <Illustration name="folder" />, title: t().noActiveMailboxesTitle, text: t().noActiveMailboxes }
          }
          phone={(row) => ({
            // each mailbox its own face: its initials on the colour Cloud gives that name everywhere
            avatar: { name: row.name },
            lines: [row.name, row.sync ? `${row.health.label} · ${row.sync.text}` : row.health.label],
            time: row.storage ?? undefined,
            marks:
              row.administrators === 0 ? (
                <Chip status="bad">{t().needOwner}</Chip>
              ) : row.attention > 0 ? (
                <Chip status="warn">{number(row.attention)}</Chip>
              ) : undefined,
          })}
          // storage drops first as the table gets narrower; the mailbox, its health, its sync, what needs doing and its
          // access (with the repair) stay
          columns={[
            {
              title: t().adminMailboxes,
              width: { min: 180, default: 240 },
              cell: (row) => (
                // the mailbox's face, then its name (the name says it, so the face is decoration)
                <Inline>
                  <Avatar name={row.name} decorative />
                  <Text>{row.name}</Text>
                </Inline>
              ),
            },
            {
              title: t().health,
              width: { min: 150, default: 150 },
              // the longest state ("Verbunden neu") stands whole as its chip
              // a mailbox that runs says so in plain words; colour only for trouble (identity B, rule 7)
              cell: (row) =>
                row.health.status ? <Chip status={row.health.status}>{row.health.label}</Chip> : <Text muted>{row.health.label}</Text>,
            },
            {
              title: t().syncShort,
              width: { min: 120, default: 140 },
              cell: (row) =>
                row.sync ? (
                  <time dateTime={row.sync.iso} title={row.sync.title}>
                    {row.sync.text}
                  </time>
                ) : (
                  <Text muted>{t().never}</Text>
                ),
            },
            { title: t().storage, width: { min: 90, default: 100 }, align: "end", cell: (row) => row.storage ?? "–", drop: true },
            {
              title: t().attentionShort,
              width: { min: 100, default: 110 },
              align: "end",
              cell: (row) =>
                row.attention > 0 ? (
                  <Text weight="medium" tone="warn">
                    {number(row.attention)}
                  </Text>
                ) : (
                  ""
                ),
            },
            {
              title: t().access,
              width: { min: 170, default: 200 },
              // the access repair is the row's one deed: a mailbox nobody can manage gets its people back here
              cell: (row) => (
                <Inline>
                  {row.administrators === 0 ? (
                    <Chip status="bad">{t().needOwner}</Chip>
                  ) : (
                    <Text>{t().accessCounts({ administrators: row.administrators, total: row.people })}</Text>
                  )}
                  {/* the shield only where someone must repair; every row opens its access too */}
                  <Show when={row.administrators === 0}>
                    <Button
                      variant="ghost"
                      icon="shield"
                      label={settings().managePermissionsFor({ name: row.name })}
                      busy={repair.loading()}
                      onClick={() => void repair.mutate({ id: row.id, name: row.name })}
                    />
                  </Show>
                </Inline>
              ),
            },
          ]}
        />
        <Show when={directory()}>
          {(view) => (
            // a setting of all of Mail: one quiet row at the end of the pane, its name on the left (label-left settings)
            <Band label={directoryText().title}>
              <Facts
                items={[
                  {
                    label: directoryText().title,
                    value: (
                      <Inline>
                        <Text>{directoryApp(view())}</Text>
                        <Show when={directoryNeedsAttention(view())}>
                          <Chip status="warn">{directoryText().needsAttention}</Chip>
                        </Show>
                        <Button variant="text" icon="adjustments" onClick={() => void configureDirectory()}>
                          {directoryText().configure}
                        </Button>
                      </Inline>
                    ),
                    hint: usesContactDirectoryDefaults(view().config) ? directoryText().defaults : directoryText().custom,
                  },
                ]}
              />
            </Band>
          )}
        </Show>
      </Pane>
    </AdminWorkspace>
  );
  return (
    <Show when={!denied()} fallback={<MailAdminAccessLost nav={props.nav} />}>
      {content()}
    </Show>
  );
}
