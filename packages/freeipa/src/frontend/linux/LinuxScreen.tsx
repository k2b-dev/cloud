import AdminWorkspace from "@k2b/cloud/ssr/AdminWorkspace";
import { query } from "@k2b/stdlib/solid";
import { Bar, Button, Failed, type NavProps, Notice, Pane, Table, Text, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { LinuxIdentity } from "../../backend/accounts/snapshot";
import { accountMessages } from "../account/messages";

/** A page of identities; `next` continues after its last one. */
type Page = { identities: LinuxIdentity[]; next: string | null };

/** The first page as the server read it; null when the read failed. */
export type LinuxPage = Page | null;

const dash = (value: string | number | null) => (value === null ? <Text muted>–</Text> : String(value));

/** The Linux IDs of every FreeIPA user, also preserved ones, by username, as the last account sync stored them. */
export default function LinuxScreen(props: { nav: NavProps; initial: LinuxPage }) {
  const locale = useLocale();
  const t = createMemo(() => accountMessages.resolve([locale()]).t);
  // a first read that failed on the server waits for the retry
  const [retried, setRetried] = createSignal(false);
  const pages = query.createInfinite<"linux", Page, string>({
    source: () => "linux",
    initial: { source: "linux", pages: props.initial ? [props.initial] : [] },
    enabled: () => props.initial !== null || retried(),
    loadPage: async (_, { cursor, abortSignal }) => {
      const response = await apiClient["linux-identities"].$get(
        { query: cursor ? { after: cursor } : {} },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().loadFailed);
      return response.json();
    },
    getNextCursor: (page) => page.next,
  });
  onCleanup(pages.abort);
  // a failed read is tried again the way it was made: the whole list again, or the next page
  const [lastRead, setLastRead] = createSignal<"refresh" | "more">("more");
  const refresh = () => {
    setLastRead("refresh");
    void pages.refresh();
  };
  const reading = () => pages.loading() || pages.refreshing();
  const more = () => {
    if (reading()) return;
    setLastRead("more");
    void pages.loadMore();
  };
  const rows = () => pages.pages().flatMap((page) => page.identities);
  const neverLoaded = () => pages.pages().length === 0 && !pages.loading();
  const ids = (row: LinuxIdentity) => `${row.uidNumber ?? "–"} / ${row.gidNumber ?? "–"}`;
  return (
    <AdminWorkspace nav={props.nav}>
      <Pane label={t().linuxIdentities} scrollKey="freeipa-linux">
        <Show
          when={!neverLoaded()}
          fallback={
            <Failed
              text={t().loadFailed}
              onRetry={() => {
                if (retried()) refresh();
                else setRetried(true);
              }}
            />
          }
        >
          <Table
            label={t().linuxIdentities}
            rows={rows()}
            rowKey={(row) => row.externalId}
            loading={pages.loading()}
            empty={{ icon: "terminal-2", text: t().noIdentities }}
            // on the phone the IDs are the second line, a preserved user's state before them
            phone={(row) => ({
              lines: [
                row.handle,
                row.preserved ? (
                  <>
                    <Text muted>{t().preserved}</Text> · {ids(row)}
                  </>
                ) : (
                  ids(row)
                ),
              ],
            })}
            columns={[
              {
                title: t().person,
                width: { min: 160, default: 220 },
                cell: (row) => (
                  <>
                    <Text weight="strong">{row.handle}</Text>
                    <Show when={row.preserved}>
                      {" "}
                      <Text muted>· {t().preserved}</Text>
                    </Show>
                  </>
                ),
              },
              { title: t().uidNumber, width: { min: 110, default: 130 }, cell: (row) => dash(row.uidNumber) },
              { title: t().gidNumber, width: { min: 110, default: 130 }, cell: (row) => dash(row.gidNumber) },
              { title: t().home, width: { min: 160, default: 240 }, drop: true, cell: (row) => dash(row.home) },
              { title: t().shell, width: { min: 120, default: 160 }, drop: true, cell: (row) => dash(row.shell) },
            ]}
          />
          <Show when={pages.error()}>
            {(error) => (
              <Notice
                tone="bad"
                icon="alert-circle"
                primary={{ label: t().retry, onClick: () => (lastRead() === "refresh" ? refresh() : more()) }}
              >
                {error().message}
              </Notice>
            )}
          </Show>
          <Show when={pages.hasMore() && !pages.error()}>
            <Bar
              end={
                <Button icon="chevrons-down" busy={pages.loadingMore()} disabled={reading()} onClick={more}>
                  {t().loadMore}
                </Button>
              }
            />
          </Show>
        </Show>
      </Pane>
    </AdminWorkspace>
  );
}
